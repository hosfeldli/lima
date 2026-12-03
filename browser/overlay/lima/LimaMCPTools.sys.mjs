/* The browser half of Lima's MCP tools. The runtime has already checked
 * hard denials, grants and bulk previews before it asks for any of these;
 * this module only acts in the most recent regular window. Private windows
 * and Mini Lima are never read or changed: their tabs have no ids here.
 *
 * Tools work while nobody is watching: Lima in the background, a window
 * minimized or on another Space. Nothing here focuses a window or raises
 * Lima, and reading or picturing a tab never selects it; an unloaded tab is
 * loaded in the background first. Only tabs_switch and tabs_open with
 * background false change the selected tab, and only inside Lima. */

import { removeEmptyFolder, tabId } from "resource://lima/LimaSidebarPlaces.sys.mjs";
import { mainWindow, tabURL } from "resource://lima/LimaTabs.sys.mjs";
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBrowsingRewind: "resource://lima/LimaBrowsingRewind.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaTabCleanup: "resource://lima/LimaBrowsingRewind.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const web = url => /^https?:\/\//i.test(String(url ?? ""));
const nullPrincipal = () => Services.scriptSecurityManager.createNullPrincipal({});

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

function findTab(win, id) {
  const tab = id ? visibleTabs(win).find(item => tabId(item) === id) : win.gBrowser.selectedTab;
  if (!tab || tab.closing) throw new Error(`No tab with id ${id} in the user's regular Lima windows. Call tabs_list to get current ids.`);
  return tab;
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

const loaded = tab => !!tab.linkedPanel && !tab.hasAttribute("pending") && !tab.hasAttribute("busy")
  && !!tab.linkedBrowser?.browsingContext?.currentWindowGlobal;

/** Loads a tab Lima unloaded (or hasn't restored yet) without selecting it. */
async function ensureLoaded(tab) {
  if (loaded(tab)) return;
  if (!tab.linkedPanel || tab.hasAttribute("pending")) tab.linkedBrowser.reload();
  for (let waited = 0; waited < 15000 && !tab.closing && !loaded(tab); waited += 100) {
    await new Promise(resolve => lazy.setTimeout(resolve, 100));
  }
  if (!loaded(tab)) throw new Error("That tab didn't finish loading. Try again in a moment.");
}

/** The page in a tab, checked against the address the user allowed. */
async function pageActor(tab, url) {
  if (tabURL(tab) !== url) throw new Error("The page changed before it could be read.");
  await ensureLoaded(tab);
  if (tabURL(tab) !== url) throw new Error("The page changed before it could be read.");
  const actor = tab.linkedBrowser?.browsingContext?.currentWindowGlobal?.getActor("LimaPage");
  if (!actor) throw new Error("That tab hasn't loaded yet. Try again in a moment.");
  return actor;
}

/** A picture of what's visible, at most 1280 pixels wide. */
async function screenshot(win, tab, url) {
  await pageActor(tab, url);
  const browser = tab.linkedBrowser;
  const width = browser.clientWidth || 1280;
  const scale = Math.min(1, 1280 / width);
  const bitmap = await browser.browsingContext.currentWindowGlobal.drawSnapshot(null, scale, "white");
  try {
    const canvas = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    return { png: canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, ""), width: bitmap.width, height: bitmap.height };
  } finally { bitmap.close(); }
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
  "mcp.tabs.open": (win, { url, background }) => {
    if (!web(url)) throw new Error("Apps can open only web addresses.");
    const tab = win.gBrowser.addTab(url, { triggeringPrincipal: nullPrincipal(), inBackground: background !== false });
    if (background === false) win.gBrowser.selectedTab = tab;
    return { id: tabId(tab) };
  },
  "mcp.tabs.close": async (win, { ids }) => {
    const tabs = visibleTabs(win).filter(tab => ids.includes(tabId(tab)));
    const done = await lazy.LimaTabCleanup.apply(win, tabs.map(tab => ({ tabId: tabId(tab), url: tabURL(tab), action: "close" })));
    return { closed: done.closed, kept: tabs.length - done.closed, run: done.id };
  },
  "mcp.tabs.switch": (win, { id }) => {
    win.gBrowser.selectedTab = findTab(win, id);
    return { switched: true };
  },
  "mcp.tabs.move": async (win, { id, folder }) => {
    const tab = findTab(win, id);
    const into = folderById(win, folder);
    const done = await lazy.LimaTabCleanup.apply(win, [{ tabId: tabId(tab), url: tabURL(tab), action: "file", into: into.id }]);
    return { moved: done.filed > 0, run: done.filed ? done.id : null };
  },
  "mcp.tabs.navigate": (win, { id, action, url }) => {
    const browser = findTab(win, id).linkedBrowser;
    if (action === "back") browser.goBack();
    else if (action === "forward") browser.goForward();
    else if (action === "reload") browser.reload();
    else {
      if (!web(url)) throw new Error("Apps can open only web addresses.");
      browser.fixupAndLoadURIString(url, { triggeringPrincipal: nullPrincipal() });
    }
    return { ok: true };
  },
  "mcp.page.read": async (win, { id, url, part }) => (await pageActor(findTab(win, id), url)).sendQuery("mcp:read", { url, part }),
  "mcp.page.screenshot": (win, { id, url }) => screenshot(win, findTab(win, id), url),
  "mcp.folders.list": win => ({ folders: folders(win) }),
  "mcp.folders.create": async (win, { name, ids }) => {
    const label = String(name ?? "").trim().slice(0, 80);
    if (!label) throw new Error("Name the folder.");
    if (ids?.length) {
      const tabs = visibleTabs(win).filter(tab => ids.includes(tabId(tab)));
      const done = await lazy.LimaTabCleanup.apply(win, tabs.map(tab => ({ tabId: tabId(tab), url: tabURL(tab), action: "group", destination: label })));
      return { grouped: done.grouped, run: done.grouped ? done.id : null };
    }
    const folder = win.gZenFolders.createFolder([], { label });
    return { id: folder?.id ?? null };
  },
  "mcp.folders.rename": (win, { id, name, expect }) => {
    const folder = folderById(win, id);
    const from = String(folder.label ?? "");
    if (expect !== undefined && expect !== null && from !== expect) throw new Error("That folder was renamed since.");
    const label = String(name ?? "").trim().slice(0, 80);
    if (!label) throw new Error("Name the folder.");
    folder.label = label;
    return { from, name: label };
  },
  "mcp.folders.remove": async (win, { id }) => {
    const folder = folderById(win, id);
    if (!(await removeEmptyFolder(win, folder))) throw new Error("The folder has tabs in it now, so it stays.");
    return { removed: true };
  },
  "mcp.cleanup.preview": win => cleanupReview(win),
  "mcp.cleanup.plan": (win, { keys }) => ({
    changes: cleanupReview(win).suggestions.flatMap(entry => entry.changes).filter(change => keys.includes(change.key)),
  }),
  "mcp.cleanup.apply": async (win, { keys }) => {
    const done = await lazy.LimaTabCleanup.applySuggestions(win, null, keys);
    return { ...done, run: done.id };
  },
  "mcp.undo.cleanup": (win, { run }) => lazy.LimaTabCleanup.undo(win, run),
  "mcp.bookmarks.search": async (win, { query }) => {
    const found = await lazy.PlacesUtils.bookmarks.search(String(query ?? ""));
    return found.filter(item => web(item.url?.href ?? item.url)).slice(0, 200)
      .map(item => ({ guid: item.guid, title: item.title ?? "", url: String(item.url?.href ?? item.url) }));
  },
  "mcp.bookmarks.add": async (win, { url, title }) => {
    if (!web(url)) throw new Error("Apps can bookmark only web addresses.");
    const item = await lazy.PlacesUtils.bookmarks.insert({ parentGuid: lazy.PlacesUtils.bookmarks.unfiledGuid, url,
      title: String(title || url).slice(0, 300) });
    return { guid: item.guid };
  },
  "mcp.bookmarks.remove": async (win, { guid }) => {
    const item = await lazy.PlacesUtils.bookmarks.fetch(guid);
    if (!item || !web(item.url?.href)) throw new Error("That bookmark is gone.");
    await lazy.PlacesUtils.bookmarks.remove(guid);
    return { removed: true };
  },
  "mcp.history.search": (win, { query, since, until }) => searchHistory(query ?? "", since, until),
  "mcp.history.reopen": (win, { ids }) => lazy.LimaBrowsingRewind.restore(win, ids ?? []),
  "mcp.notes.trash": (win, { noteId }) => lazy.LimaNotesBookmarks.trashNote(noteId).then(() => ({ trashed: true })),
};

export const LimaMCPTools = {
  handles: kind => Object.hasOwn(requests, kind),
  answer(request) {
    return requests[request.kind](regularWindow(), request);
  },
};
