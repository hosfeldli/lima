/* Notes an app files over MCP show in the sidebar too.
 *
 * A note you make in a sidebar folder is a note row there (a tab of
 * about:lima?note=…) and a bookmark in the Notebook. When an app files a
 * note into a Notebook folder (notes_create with a folder, notes_organize,
 * or any MCP browser request that names a note), Lima looks for the sidebar
 * folder with that name (ui/note-rows.sys.mjs) and puts the note's row
 * there, exactly where a note you made in that folder would be: unloaded,
 * in the background, never selected and never switching Space. A row an
 * app placed follows the note when it moves again, and goes when the note
 * moves somewhere the sidebar has no folder for, or is deleted (Undo in
 * Integrations). Rows you placed yourself are left alone.
 *
 * It reacts to where the note is, not to which tool moved it, so any tool
 * that files a note gets this. Nothing here runs unless an app asked. */
import { sidebarFolderFor } from "resource://lima-ui/note-rows.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  noteIdFromURL: "resource://lima/LimaNotesBookmarks.sys.mjs",
  noteURL: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  parentOf: "resource://lima/LimaSidebarPlaces.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
});

/** Marks a row an app placed (kept across restarts with the session). */
export const PLACED = "lima-note-placed";
/** One placement at a time per note, in the order they were asked for. */
const queues = new Map();

const placedByApp = tab => {
  try { return lazy.SessionStore.getCustomTabValue(tab, PLACED) === "1"; } catch { return false; }
};

function rowsFor(win, noteId) {
  return [...lazy.LimaZen.allTabs(win)].filter(tab => !tab.closing && tab.isConnected &&
    lazy.noteIdFromURL(lazy.tabURL(tab) ?? "") === noteId);
}

/** The window's folders, as the matcher reads them. */
function sidebarFolders(win) {
  const active = lazy.LimaZen.activeSpaceId(win);
  return [...win.document.querySelectorAll("zen-folder")].filter(folder => folder.isZenFolder && !folder.isLiveFolder && folder.isConnected)
    .map(folder => {
      const path = [];
      for (let at = folder; at; at = lazy.parentOf(at)) if (at.isZenFolder) path.unshift(at.label);
      return { id: folder.id, path, active: folder.closest("zen-workspace")?.id === active, folder };
    });
}

/** Puts `tab` in `folder` without switching Space or selecting it. */
function file(win, tab, folder) {
  const space = folder.closest("zen-workspace")?.id;
  if (space) lazy.LimaZen.moveTabToSpace(win, tab, space);
  folder.addTabs([tab]);
}

async function placeNow(win, noteId) {
  const where = await lazy.LimaNotesBookmarks.notebookPlace(noteId);
  const rows = rowsFor(win, noteId);
  const folders = sidebarFolders(win);
  const id = where && sidebarFolderFor(where.names, folders);
  const folder = id ? folders.find(item => item.id === id).folder : null;
  if (!folder) {
    // Moved where the sidebar has no folder (or archived, or gone): a row
    // an app put somewhere goes; the one you're on stays.
    const leaving = rows.filter(tab => placedByApp(tab) && !tab.selected);
    if (leaving.length) win.gBrowser.removeTabs(leaving, { animate: false });
    return { placed: false };
  }
  if (rows.some(tab => lazy.parentOf(tab) === folder)) return { placed: true, already: true };
  // A row an app placed earlier, or the note open as a loose tab, moves in;
  // otherwise a new row, as New Note in that folder makes.
  const loose = tab => !tab.pinned && !tab.group && !tab.hasAttribute("zen-essential");
  let tab = rows.find(placedByApp) ?? rows.find(loose);
  if (!tab) {
    tab = win.gBrowser.addTab(lazy.noteURL(noteId), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      inBackground: true, createLazyBrowser: true, skipAnimation: true, lazyTabTitle: where.title || "Untitled" });
    lazy.SessionStore.setCustomTabValue(tab, PLACED, "1");
  }
  file(win, tab, folder);
  return { placed: true, folder: folder.label };
}

export const LimaNoteRows = {
  /** Puts the note's row in the sidebar folder its Notebook folder names. */
  place(win, noteId) {
    if (!win || !noteId) return Promise.resolve({ placed: false });
    const run = (queues.get(noteId) ?? Promise.resolve()).catch(() => {}).then(() => placeNow(win, noteId));
    const tail = run.catch(() => {}).finally(() => { if (queues.get(noteId) === tail) queues.delete(noteId); });
    queues.set(noteId, tail);
    return run;
  },

  /** The note was deleted: rows an app placed for it go. */
  forget(noteId) {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win.closed || !win.gBrowser) continue;
      const leaving = rowsFor(win, noteId).filter(tab => placedByApp(tab) && !tab.selected);
      if (leaving.length) win.gBrowser.removeTabs(leaving, { animate: false });
    }
  },
};
