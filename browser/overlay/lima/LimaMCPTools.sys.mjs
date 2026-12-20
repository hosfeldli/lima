/* The browser half of Lima's MCP tools. The runtime has already checked
 * hard denials, grants and bulk previews before it asks for any of these;
 * this module only acts in the most recent regular window. Private windows
 * and Mini Lima are never read or changed: their tabs have no ids here.
 *
 * Apps read here (decided 2026-12-04), and since 2026-12-18 arrange under
 * their own switch: move a tab into a folder, make or rename a tab folder,
 * move or rename a Notebook folder (MCPTools.browserArrange), each with
 * Undo. Nothing here opens, closes, switches or reloads a tab or applies
 * Cleanup, and nothing reads what a page holds (its text, DOM or a picture
 * of it, decided 2026-12-08): titles and addresses only. The runtime
 * refuses any other kind before it gets here (MCPTools.browserReads and
 * browserArrange), and mcp-reach.test.mjs checks this list.
 *
 * Tools work while nobody is watching: Lima in the background, a window
 * minimized or on another Space. Nothing here focuses a window or raises
 * Lima, and nothing selects or loads a tab. */

import { removeEmptyFolder, tabId } from "resource://lima/LimaSidebarPlaces.sys.mjs";
import { mainWindow, tabURL } from "resource://lima/LimaTabs.sys.mjs";
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaTabCleanup: "resource://lima/LimaBrowsingRewind.sys.mjs",
  broadcastToLimaPages: "resource://lima/actors/LimaParent.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaReading: "resource://lima/LimaReading.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const web = url => /^https?:\/\//i.test(String(url ?? ""));

function regularWindow() {
  const win = mainWindow();
  if (!win || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Open a regular Lima window.");
  return win;
}

/** The current space's tabs, as the sidebar shows them. */
function visibleTabs(win) {
  return [...win.gBrowser.tabs].filter(tab => !tab.closing && !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab") &&
    LimaZen.inActiveSpace(win, tab));
}

function describe(tab) {
  const folder = tab.group?.isZenFolder ? tab.group : null;
  return { id: tabId(tab), title: tab.label || tabURL(tab), url: tabURL(tab), folder: folder ? String(folder.label ?? "") : null,
    folderId: folder?.id ?? null, pinned: !!tab.pinned || tab.hasAttribute("zen-essential"), selected: tab.selected,
    loaded: !!tab.linkedPanel && !tab.hasAttribute("pending") };
}

function folders(win) {
  return [...LimaZen.activeSpace(win)?.querySelectorAll("zen-folder") ?? []].map(folder => ({
    id: folder.id, name: String(folder.label ?? ""), parent: folder.group?.isZenFolder ? folder.group.id : null,
    live: !!folder.isLiveFolder, tabs: folder.querySelectorAll("tab").length,
  }));
}

function folderById(win, id) {
  const folder = id && win.document.getElementById(id);
  if (!folder?.isZenFolder || !LimaZen.activeSpace(win)?.contains(folder)) throw new Error(`No folder with id ${id}. Call folders_list to get current ids.`);
  return folder;
}

const folderName = name => {
  const label = String(name ?? "").trim().slice(0, 80);
  if (!label) throw new Error("Name the folder.");
  return label;
};

/** A Notebook folder by its path inside Notes ("Recipes/Desserts"), without
 * making it. The top of Notes is "". */
async function noteFolder(path) {
  const B = lazy.PlacesUtils.bookmarks;
  let guid = await lazy.LimaNotesBookmarks.defaultFolderGuid();
  for (const part of String(path ?? "").split("/").map(item => item.trim()).filter(Boolean)) {
    let found = null;
    await B.fetch({ parentGuid: guid }, child => { if (!found && child.type === B.TYPE_FOLDER && child.title === part) found = child.guid; });
    if (!found) throw new Error(`There's no note folder Notes/${path}. Call notes_folders for the folders.`);
    guid = found;
  }
  return guid;
}

/** A Notebook folder's path inside Notes, for replies. */
async function notePath(guid) {
  const root = await lazy.LimaNotesBookmarks.defaultFolderGuid();
  const parts = [];
  for (let at = guid, depth = 0; at && at !== root && depth < 10; depth++) {
    const item = await lazy.PlacesUtils.bookmarks.fetch(at);
    if (!item) break;
    parts.unshift(item.title);
    at = item.parentGuid;
  }
  return parts.join("/");
}

async function renameNoteFolder(guid, title, expect = null) {
  const root = await lazy.LimaNotesBookmarks.defaultFolderGuid();
  const item = await lazy.PlacesUtils.bookmarks.fetch(guid);
  if (!item || item.type !== lazy.PlacesUtils.bookmarks.TYPE_FOLDER || guid === root) throw new Error("That note folder is gone.");
  if (expect !== null && item.title !== expect) throw new Error("That note folder was renamed since.");
  if (guid === Services.prefs.getStringPref("lima.notes.archiveFolderGuid", "") || (item.parentGuid === root && item.title.toLowerCase() === "archive")) {
    throw new Error("The Archive keeps its name.");
  }
  await lazy.PlacesUtils.bookmarks.update({ guid, title: folderName(title) });
  lazy.broadcastToLimaPages("notes.bookmarks");
  return { guid, from: item.title, path: await notePath(guid) };
}

/** Undo of an arranging change (your click on a toast or in Settings). */
async function undoArrange(win, undo) {
  switch (undo.kind) {
    case "folderCreate": {
      const folder = folderById(win, undo.id);
      if (!(await removeEmptyFolder(win, folder))) throw new Error("The folder has tabs in it now, so it stays.");
      return { removed: true };
    }
    case "folderRename": {
      const folder = folderById(win, undo.id);
      if (String(folder.label ?? "") !== undo.now) throw new Error("That folder was renamed since.");
      folder.label = folderName(undo.name);
      return { renamed: true };
    }
    case "noteFolderMove":
      await lazy.LimaNotesBookmarks.moveFolder(undo.guid, undo.parentGuid);
      return { moved: true };
    case "noteFolderRename":
      await renameNoteFolder(undo.guid, undo.name, undo.now);
      return { renamed: true };
  }
  throw new Error("Lima can't undo this.");
}

/** Visited web pages, newest first: every word in the title or address,
 * between `since` and `until` (milliseconds), at most 500. */
async function searchHistory(query, since, until) {
  const db = await lazy.PlacesUtils.promiseDBConnection();
  const words = String(query ?? "").split(/\s+/).filter(Boolean).slice(0, 8);
  const params = { since: Math.round((Number(since) || 0) * 1000), until: Math.round((Number(until) || 8.64e15) * 1000) };
  const matches = words.map((word, index) => {
    params[`w${index}`] = `%${word.replace(/[\\%_]/g, "\\$&")}%`;
    return `(url LIKE :w${index} ESCAPE '\\' OR title LIKE :w${index} ESCAPE '\\')`;
  });
  const rows = await db.execute(`SELECT url, title, last_visit_date FROM moz_places
    WHERE hidden = 0 AND last_visit_date NOT NULL AND last_visit_date >= :since AND last_visit_date < :until
    AND (substr(url, 1, 7) = 'http://' OR substr(url, 1, 8) = 'https://') ${matches.map(match => `AND ${match}`).join(" ")}
    ORDER BY last_visit_date DESC LIMIT 500`, params);
  return rows.map(row => ({ url: row.getResultByName("url"), title: row.getResultByName("title") ?? "",
    visitedAt: Math.round((row.getResultByName("last_visit_date") ?? 0) / 1000) }))
    .filter(row => web(row.url));
}

/** Cleanup's current suggestions, each change with its key. */
function cleanupReview(win) {
  const { total, protected: kept, suggestions } = lazy.LimaTabCleanup.analyze(win, null);
  return { total, protected: kept.length,
    suggestions: suggestions.filter(entry => !["file", "empty", "folders"].includes(entry.id)).map(entry => ({
      category: entry.id, title: entry.title, detail: entry.detail,
      changes: entry.changes.map(({ key, title, action, destination }) => ({ key, title, action, destination })),
    })) };
}

const requests = {
  "mcp.tabs.list": win => ({ tabs: visibleTabs(win).map(describe) }),
  // browser_context: the active tab, how many are open, and the folders.
  "mcp.context": win => {
    const tabs = visibleTabs(win);
    const selected = win.gBrowser.selectedTab;
    return { tab: tabs.includes(selected) ? describe(selected) : null, tabCount: tabs.length, folders: folders(win) };
  },
  "mcp.tabs.describe": (win, { ids }) => ({
    tabs: ids?.length ? visibleTabs(win).filter(tab => ids.includes(tabId(tab))).map(describe) : [describe(win.gBrowser.selectedTab)],
  }),
  "mcp.folders.list": win => ({ folders: folders(win) }),
  "mcp.cleanup.preview": win => cleanupReview(win),
  // Arranging (its own switch in Settings → Integrations), each undoable.
  "mcp.tabs.move": async (win, { id, folder }) => {
    const tab = visibleTabs(win).find(item => tabId(item) === id);
    if (!tab) throw new Error(`No tab with id ${id}. Call tabs_list to get current ids.`);
    const into = folderById(win, folder);
    const done = await lazy.LimaTabCleanup.apply(win, [{ tabId: tabId(tab), url: tabURL(tab), action: "file", into: into.id }]);
    return { moved: done.filed > 0, run: done.filed ? done.id : null, folder: String(into.label ?? "") };
  },
  "mcp.folders.create": async (win, { name, ids }) => {
    const label = folderName(name);
    if (ids?.length) {
      const tabs = visibleTabs(win).filter(tab => ids.includes(tabId(tab)));
      const done = await lazy.LimaTabCleanup.apply(win, tabs.map(tab => ({ tabId: tabId(tab), url: tabURL(tab), action: "group", destination: label })));
      return { grouped: done.grouped, run: done.grouped ? done.id : null };
    }
    const folder = win.gZenFolders.createFolder([], { label });
    return { id: folder?.id ?? null, grouped: 0 };
  },
  "mcp.folders.rename": (win, { id, name }) => {
    const folder = folderById(win, id);
    const from = String(folder.label ?? "");
    folder.label = folderName(name);
    return { from, name: folder.label };
  },
  "mcp.notes.folderMove": async (win, { folder, into }) => {
    const guid = await noteFolder(folder);
    if (guid === (await lazy.LimaNotesBookmarks.defaultFolderGuid())) throw new Error("Notes itself stays where it is.");
    const { parentGuid } = await lazy.LimaNotesBookmarks.moveFolder(guid, await noteFolder(into));
    return { guid, from: parentGuid, path: await notePath(guid) };
  },
  "mcp.notes.folderRename": async (win, { folder, name }) => renameNoteFolder(await noteFolder(folder), name),
  // pages_summary (its own switch): Reader View's text of one tab, which
  // the runtime turns into quoted key sentences; the app never gets this.
  "mcp.tabs.article": async (win, { id }) => {
    const tab = visibleTabs(win).find(item => tabId(item) === id);
    if (!tab) throw new Error(`No tab with id ${id}. Call tabs_list to get current ids.`);
    return lazy.LimaReading.article(tab);
  },
  "mcp.undo.arrange": (win, { undo }) => undoArrange(win, undo ?? {}),
  // Undo from Settings → Integrations for a Cleanup run an app made in Lima 6.0:
  // your click, not the app's.
  "mcp.undo.cleanup": (win, { run }) => lazy.LimaTabCleanup.undo(win, run),
  "mcp.bookmarks.search": async (win, { query }) => {
    const found = await lazy.PlacesUtils.bookmarks.search(String(query ?? ""));
    return found.filter(item => web(item.url?.href ?? item.url)).slice(0, 200)
      .map(item => ({ guid: item.guid, title: item.title ?? "", url: String(item.url?.href ?? item.url) }));
  },
  "mcp.history.search": (win, { query, since, until }) => searchHistory(query ?? "", since, until),
  // Undo of a note an app created (your click in Settings).
  "mcp.notes.trash": (win, { noteId }) => lazy.LimaNotesBookmarks.trashNote(noteId).then(() => ({ trashed: true })),
};

/** What an app arranged shows as a toast with Undo in the front regular
 * window, as your own changes do; Undo is your click (mcp.access.undo), and
 * the same change keeps its line and Undo in Settings → Integrations. */
export function arrangedToast({ entry, app, title } = {}, win = null) {
  try { win ??= regularWindow(); } catch { return null; }
  return lazy.showToast(win, { title: String(title ?? "").slice(0, 120), detail: String(app ?? "An app").slice(0, 60),
    undo: () => lazy.LimaBridge.request("mcp.access.undo", { id: entry }),
    onError: (label, error) => lazy.showToast(win, { title: "Couldn't undo that", detail: error.message, tone: "bad" }) });
}

export const LimaMCPTools = {
  /** Listens for arranging changes (once, from startBrowserRequests). */
  start() {
    lazy.LimaBridge.onEvent(({ event, data }) => { if (event === "mcp.arranged") arrangedToast(data); });
  },
  handles: kind => Object.hasOwn(requests, kind),
  answer(request) {
    return requests[request.kind](regularWindow(), request);
  },
};
