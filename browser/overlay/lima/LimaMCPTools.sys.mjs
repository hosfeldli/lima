/* The browser half of Lima's MCP tools. The runtime has already checked
 * hard denials, grants and bulk previews before it asks for any of these;
 * this module only acts in the most recent regular window. Private windows
 * and Mini Lima are never read or changed: their tabs have no ids here.
 *
 * Apps only read here (decided 2026-12-04): nothing in this module opens,
 * closes, moves, switches or reloads a tab, changes a folder or applies
 * Cleanup, and nothing reads what a page holds (its text, DOM or a picture
 * of it, decided 2026-12-08): titles and addresses only. The runtime
 * refuses any other kind before it gets here
 * (MCPTools.browserReads), and mcp-reach.test.mjs checks this list.
 *
 * Tools work while nobody is watching: Lima in the background, a window
 * minimized or on another Space. Nothing here focuses a window or raises
 * Lima, and nothing selects or loads a tab. */

import { tabId } from "resource://lima/LimaSidebarPlaces.sys.mjs";
import { mainWindow, tabURL } from "resource://lima/LimaTabs.sys.mjs";
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaTabCleanup: "resource://lima/LimaBrowsingRewind.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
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

export const LimaMCPTools = {
  handles: kind => Object.hasOwn(requests, kind),
  answer(request) {
    return requests[request.kind](regularWindow(), request);
  },
};
