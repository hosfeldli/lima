/* Notes an app files over MCP show in the sidebar too.
 *
 * A note you make in a sidebar folder is a note row there (a tab of
 * about:lima?note=…) and a bookmark in the Notebook. When an app files a
 * note into a Notebook folder (notes_create with a folder, notes_organize,
 * or any MCP browser request that names a note), Lima looks for the sidebar
 * folder with that name (ui/note-rows.sys.mjs) and puts the note's row
 * there, exactly where a note you made in that folder would be: unloaded,
 * in the background, never selected and never switching Space. A row an
 * app placed (remembered by note, in lima.notes.appPlacedRows) follows the
 * note when it moves again, and goes when the note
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
});

/** The notes whose rows an app placed (a pref, so it outlives a restart
 * and a row Zen rebuilds as it moves between folders). */
export const PLACED_PREF = "lima.notes.appPlacedRows";
/** One placement at a time per note, in the order they were asked for. */
const queues = new Map();

function placedNotes() {
  try { return new Set(JSON.parse(Services.prefs.getStringPref(PLACED_PREF, "[]"))); } catch { return new Set(); }
}
function markPlaced(noteId, placed) {
  const notes = placedNotes();
  if (notes.has(noteId) === placed) return;
  if (placed) notes.add(noteId); else notes.delete(noteId);
  Services.prefs.setStringPref(PLACED_PREF, JSON.stringify([...notes].slice(-500)));
}
/** A row an app placed: one of its note's rows saved in a folder (never a
 * loose tab of the note you have open). */
const placedByApp = (tab, noteId) => placedNotes().has(noteId) && tab.pinned && !!tab.group?.isZenFolder;
const tick = (win, ms) => new Promise(resolve => win.setTimeout(resolve, ms));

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
async function file(win, tab, folder) {
  for (let attempt = 0; attempt < 3 && tab.isConnected && !tab.closing; attempt++) {
    const space = folder.closest("zen-workspace")?.id;
    if (space && tab.getAttribute("zen-workspace-id") !== space) lazy.LimaZen.moveTabToSpace(win, tab, space);
    folder.addTabs([tab]);
    // Zen settles a new tab into its Space a moment after it opens, which
    // can take it out of the folder again: check, and file it once more.
    await tick(win, 60);
    if (lazy.parentOf(tab) === folder) return true;
  }
  return lazy.parentOf(tab) === folder;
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
    const leaving = rows.filter(tab => placedByApp(tab, noteId) && !tab.selected);
    if (leaving.length) win.gBrowser.removeTabs(leaving, { animate: false });
    if (!rows.some(tab => tab.isConnected && !tab.closing && !leaving.includes(tab) && placedByApp(tab, noteId))) markPlaced(noteId, false);
    return { placed: false };
  }
  if (rows.some(tab => lazy.parentOf(tab) === folder)) return { placed: true, already: true };
  // A row an app placed earlier, or the note open as a loose tab, moves in;
  // otherwise a new row, as New Note in that folder makes.
  const loose = tab => !tab.pinned && !tab.group && !tab.hasAttribute("zen-essential");
  let tab = rows.find(row => placedByApp(row, noteId)) ?? rows.find(loose);
  if (!tab) {
    tab = win.gBrowser.addTab(lazy.noteURL(noteId), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      inBackground: true, createLazyBrowser: true, skipAnimation: true, lazyTabTitle: where.title || "Untitled" });
    markPlaced(noteId, true);
    // Let Zen settle the new tab first.
    await tick(win, 0);
  }
  const placed = await file(win, tab, folder);
  return { placed, folder: folder.label };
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
      const leaving = rowsFor(win, noteId).filter(tab => placedByApp(tab, noteId) && !tab.selected);
      if (leaving.length) win.gBrowser.removeTabs(leaving, { animate: false });
    }
    markPlaced(noteId, false);
  },
};
