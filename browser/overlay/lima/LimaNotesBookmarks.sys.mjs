/* Notes are bookmarks.
 *
 * Every note is a bookmark whose URL is about:lima?note=<id>. The bookmark
 * tree is the note organization: folders are note folders, the bookmark
 * title is the note title, moving the bookmark moves the note. Note content
 * stays in Lima's encrypted store; only titles live in places.sqlite.
 *
 * Deleting a note's last bookmark moves the note to Lima's trash (content
 * kept, restorable) instead of destroying it. Undoing the bookmark delete
 * restores it. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  broadcastToLimaPages: "resource://lima/actors/LimaParent.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const NOTE_URL_PREFIX = "about:lima?note=";
const FOLDER_PREF = "lima.notes.defaultFolderGuid";
const ARCHIVE_PREF = "lima.notes.archiveFolderGuid";
// Where each archived note came from, so Restore puts it back: {noteId: folderGuid}.
const ARCHIVED_FROM_PREF = "lima.notes.archivedFrom";
// Notes whose bookmark was deleted but that aren't in the trash yet. Saved, so
// quitting or a runtime failure in between can't bring them back.
const PENDING_TRASH_PREF = "lima.notes.pendingTrash";
const TRASH_DELAY_MS = 1500;
const ARCHIVE_SYNC_DELAY_MS = 100;

function log(message) {
  dump(`[lima] notes-bookmarks: ${message}\n`);
}

export function noteURL(id) {
  return NOTE_URL_PREFIX + encodeURIComponent(id);
}

export function noteIdFromURL(url) {
  if (typeof url !== "string" || !url.startsWith(NOTE_URL_PREFIX)) return null;
  return decodeURIComponent(url.slice(NOTE_URL_PREFIX.length).split("&")[0]);
}

class NotesBookmarks {
  #started = false;
  #pendingTrash = new Map();
  #defaultFolder = null;
  /** Writes we made ourselves ("event-type:guid"), so observers don't echo
   * them back. Keyed by event too: an unconsumed insert must never hide the
   * user later deleting the same bookmark. */
  #ownWrites = new Set();
  #archiveSync = null;

  async start() {
    if (this.#started) return;
    this.#started = true;
    lazy.PlacesUtils.observers.addListener(
      ["bookmark-added", "bookmark-removed", "bookmark-title-changed", "bookmark-url-changed", "bookmark-moved"],
      events => this.#onPlacesEvents(events).catch(error => log(`observer failed: ${error}`))
    );
    lazy.LimaBridge.onEvent(message => {
      if (message.event === "notes.changed") this.#onNoteChanged(message.data).catch(error => log(`sync failed: ${error}`));
      if (message.event === "notes.deleted") this.#removeBookmarksFor(message.data.id).catch(() => {});
    });
    await this.reconcile();
  }

  async defaultFolderGuid() {
    if (this.#defaultFolder) return this.#defaultFolder;
    const resolve = async () => {
      const saved = Services.prefs.getStringPref(FOLDER_PREF, "");
      if (saved && await lazy.PlacesUtils.bookmarks.fetch(saved)) return saved;
      const folder = await lazy.PlacesUtils.bookmarks.insert({
        parentGuid: lazy.PlacesUtils.bookmarks.menuGuid,
        type: lazy.PlacesUtils.bookmarks.TYPE_FOLDER,
        title: "Notes",
      });
      Services.prefs.setStringPref(FOLDER_PREF, folder.guid);
      return folder.guid;
    };
    this.#defaultFolder = resolve();
    try { return await this.#defaultFolder; } finally { this.#defaultFolder = null; }
  }

  /** All note bookmarks: [{guid, noteId, title, parentGuid}]. */
  async noteBookmarks() {
    const db = await lazy.PlacesUtils.promiseDBConnection();
    const rows = await db.executeCached(
      `SELECT b.guid, b.title, h.url, p.guid AS parentGuid
         FROM moz_bookmarks b
         JOIN moz_places h ON h.id = b.fk
         JOIN moz_bookmarks p ON p.id = b.parent
        WHERE h.url LIKE :like`,
      { like: NOTE_URL_PREFIX + "%" }
    );
    return rows.map(row => ({
      guid: row.getResultByName("guid"),
      title: row.getResultByName("title") ?? "",
      noteId: noteIdFromURL(row.getResultByName("url")),
      parentGuid: row.getResultByName("parentGuid"),
    }));
  }

  /** Startup: make the bookmark tree and the note store agree. */
  async reconcile() {
    let notes;
    try {
      notes = await lazy.LimaBridge.request("notes.list");
    } catch (error) {
      log(`runtime unavailable, skipping reconcile: ${error.message}`);
      return;
    }
    const bookmarks = await this.noteBookmarks();
    const byNote = new Map();
    for (const bookmark of bookmarks) {
      if (!byNote.has(bookmark.noteId)) byNote.set(bookmark.noteId, []);
      byNote.get(bookmark.noteId).push(bookmark);
    }
    let created = 0, retitled = 0, restored = 0, trashed = 0;
    const pending = this.#deleting();
    for (const note of notes) {
      const marks = byNote.get(note.id);
      if (marks) this.#setDeleting(note.id, false);
      if (!marks) {
        if (note.trashed) {
          this.#setDeleting(note.id, false);
          continue;
        }
        // Deleted just before Lima quit: finish that instead of undoing it.
        if (pending.has(note.id)) {
          if (await this.#finishTrash(note.id)) trashed++;
          continue;
        }
        // A note without a bookmark (new from an agent/MCP, or migrated):
        // give it one so it lives in the tree.
        await this.#insertBookmark(note.id, note.title, await this.defaultFolderGuid());
        created++;
        continue;
      }
      if (note.trashed) {
        await lazy.LimaBridge.request("notes.restore", { id: note.id });
        restored++;
      }
      // Bookmark title is the note title.
      const title = marks[0].title;
      if (title && title !== note.title) {
        await this.#setNoteTitle(note.id, title);
        retitled++;
      }
    }
    this.#scheduleArchiveSync();
    lazy.broadcastToLimaPages("notes.bookmarks");
    log(`reconciled ${notes.length} notes (created ${created}, retitled ${retitled}, restored ${restored}, trashed ${trashed})`);
  }

  async folderTree() {
    const bookmarks = await this.noteBookmarks();
    const folders = new Map();
    for (const bookmark of bookmarks) {
      if (!folders.has(bookmark.parentGuid)) {
        const folder = await lazy.PlacesUtils.bookmarks.fetch(bookmark.parentGuid);
        folders.set(bookmark.parentGuid, { guid: bookmark.parentGuid, title: this.#folderTitle(folder), notes: [] });
      }
      folders.get(bookmark.parentGuid).notes.push({ id: bookmark.noteId, title: bookmark.title, bookmarkGuid: bookmark.guid });
    }
    const defaultGuid = await this.defaultFolderGuid();
    if (!folders.has(defaultGuid)) folders.set(defaultGuid, { guid: defaultGuid, title: "Notes", notes: [] });
    // Include empty folders inside Notes (four levels deep) so they can
    // receive notes and folders.
    let level = [defaultGuid];
    for (let depth = 0; depth < 4 && level.length; depth++) {
      const next = [];
      for (const parentGuid of level) {
        await lazy.PlacesUtils.bookmarks.fetch({ parentGuid }, child => {
          if (child.type !== lazy.PlacesUtils.bookmarks.TYPE_FOLDER) return;
          next.push(child.guid);
          if (!folders.has(child.guid)) folders.set(child.guid, { guid: child.guid, title: child.title, notes: [] });
        });
      }
      level = next;
    }
    const seen = new Set();
    const archive = await this.#archiveFolders();
    for (const [guid, folder] of folders) {
      folder.archived = archive.has(guid);
      folder.path = await this.#path(guid);
      folder.parentGuid = guid === defaultGuid ? null : (await lazy.PlacesUtils.bookmarks.fetch(guid))?.parentGuid ?? null;
      folder.notes = folder.notes.filter(note => {
        if (seen.has(note.id)) return false;
        seen.add(note.id);
        return true;
      });
    }
    return { defaultGuid, folders: [...folders.values()] };
  }

  #folderTitle(folder) {
    if (!folder) return "Notes";
    const roots = {
      [lazy.PlacesUtils.bookmarks.toolbarGuid]: "Bookmarks Toolbar",
      [lazy.PlacesUtils.bookmarks.menuGuid]: "Bookmarks Menu",
      [lazy.PlacesUtils.bookmarks.unfiledGuid]: "Other Bookmarks",
    };
    return roots[folder.guid] ?? folder.title ?? "Folder";
  }

  async createNote({ title = "", kind = "classic", markdown = "", folderGuid = null } = {}) {
    const note = await lazy.LimaBridge.request("notes.create", { title, kind, markdown });
    // notes.changed will also arrive; #insertBookmark is idempotent per note.
    await this.#insertBookmark(note.id, note.title, folderGuid ?? (await this.defaultFolderGuid()));
    return note;
  }

  async createFolder(title, parentGuid = null) {
    const folder = await lazy.PlacesUtils.bookmarks.insert({
      parentGuid: parentGuid ?? (await this.defaultFolderGuid()),
      type: lazy.PlacesUtils.bookmarks.TYPE_FOLDER,
      title: title || "New Folder",
    });
    return { guid: folder.guid, title: folder.title };
  }

  /** Puts a folder inside another one in Notes (or at the top of Notes),
   * never inside itself. Returns the folder it was in, for Undo. */
  async moveFolder(guid, parentGuid) {
    const notesRoot = await this.defaultFolderGuid();
    const target = parentGuid || notesRoot;
    const folder = await lazy.PlacesUtils.bookmarks.fetch(guid);
    if (!folder || folder.type !== lazy.PlacesUtils.bookmarks.TYPE_FOLDER || guid === notesRoot) throw new Error("That folder can't move.");
    if (guid === Services.prefs.getStringPref(ARCHIVE_PREF, "")) throw new Error("The Archive stays where it is.");
    // The destination mustn't be the folder or anything inside it, and must be inside Notes.
    let depth = 0;
    let insideNotes = target === notesRoot;
    for (let at = target; at && !insideNotes; depth++) {
      if (at === guid) throw new Error("A folder can't go inside itself.");
      const parent = await lazy.PlacesUtils.bookmarks.fetch(at);
      if (!parent) break;
      at = parent.parentGuid;
      if (at === notesRoot) insideNotes = true;
      if (depth > 8) break;
    }
    if (target === guid) throw new Error("A folder can't go inside itself.");
    if (!insideNotes) throw new Error("Folders stay inside Notes.");
    const before = folder.parentGuid;
    if (before === target) return { parentGuid: before };
    await lazy.PlacesUtils.bookmarks.update({ guid, parentGuid: target, index: lazy.PlacesUtils.bookmarks.DEFAULT_INDEX });
    lazy.broadcastToLimaPages("notes.bookmarks");
    return { parentGuid: before };
  }

  async moveNote(noteId, folderGuid) {
    const [bookmark] = (await this.noteBookmarks()).filter(b => b.noteId === noteId);
    if (!bookmark) return false;
    await lazy.PlacesUtils.bookmarks.update({ guid: bookmark.guid, parentGuid: folderGuid, index: lazy.PlacesUtils.bookmarks.DEFAULT_INDEX });
    return true;
  }

  // MARK: Folders and the archive (for people and agents alike)

  async location(noteId) {
    const bookmark = (await this.noteBookmarks()).find(item => item.noteId === noteId);
    if (!bookmark) return null;
    return { guid: bookmark.parentGuid, path: await this.#path(bookmark.parentGuid),
      archived: bookmark.parentGuid === Services.prefs.getStringPref(ARCHIVE_PREF, "") };
  }

  /** Where a note is, as the folder names inside Notes ([] for Notes
   * itself), with its title; null when it isn't in Notes or is archived. */
  async notebookPlace(noteId) {
    const bookmark = (await this.noteBookmarks()).find(item => item.noteId === noteId);
    if (!bookmark) return null;
    const root = await this.defaultFolderGuid();
    if (bookmark.parentGuid === Services.prefs.getStringPref(ARCHIVE_PREF, "")) return null;
    const names = [];
    for (let guid = bookmark.parentGuid, depth = 0; guid !== root; depth++) {
      const folder = await lazy.PlacesUtils.bookmarks.fetch(guid);
      if (!folder || depth > 8 || guid === lazy.PlacesUtils.bookmarks.rootGuid) return null;
      names.unshift(folder.title);
      guid = folder.parentGuid;
    }
    return { names, title: bookmark.title };
  }

  async #path(guid) {
    const names = [];
    while (guid) {
      const folder = await lazy.PlacesUtils.bookmarks.fetch(guid);
      if (!folder || guid === lazy.PlacesUtils.bookmarks.rootGuid) break;
      names.unshift(this.#folderTitle(folder));
      if (guid === lazy.PlacesUtils.bookmarks.menuGuid) { if (names.length > 1) names.shift(); break; }
      guid = folder.parentGuid;
    }
    return names.join(" / ");
  }

  async ensureWorkspaceNote(note, folderGuid) {
    await this.#insertBookmark(note.id, note.title, folderGuid);
    const noteId = note.id;
    const current = await this.location(noteId);
    if (current?.guid !== await this.defaultFolderGuid()) return;
    await this.relocate(noteId, folderGuid, current.guid);
  }

  async relocate(noteId, folderGuid, expectedGuid) {
    const before = await this.location(noteId);
    if (!before || (expectedGuid && before.guid !== expectedGuid)) throw new Error("The note moved in another window.");
    const archive = Services.prefs.getStringPref(ARCHIVE_PREF, "");
    if (folderGuid === archive) return this.archiveNote(noteId);
    if (!(await this.moveNote(noteId, folderGuid))) throw new Error("That note isn't in your notebook.");
    this.#forgetArchived(noteId);
    lazy.broadcastToLimaPages("notes.bookmarks");
    return { archived: false };
  }

  /** The folder at `path` ("Recipes/Desserts") inside Notes, made as needed. */
  async folderAt(path) {
    let parentGuid = await this.defaultFolderGuid();
    const parts = String(path ?? "").split("/").map(part => part.trim()).filter(Boolean).slice(0, 4);
    if (!parts.length) return parentGuid;
    for (const part of parts) {
      if (part.length > 80) throw new Error("Folder names are at most 80 characters.");
      if (part.toLowerCase() === "archive" && parentGuid === (await this.defaultFolderGuid())) throw new Error("Use archive to put notes in the Archive.");
      let found = null;
      await lazy.PlacesUtils.bookmarks.fetch({ parentGuid }, child => {
        if (!found && child.type === lazy.PlacesUtils.bookmarks.TYPE_FOLDER && child.title === part) found = child.guid;
      });
      parentGuid = found ?? (await this.createFolder(part, parentGuid)).guid;
    }
    return parentGuid;
  }

  /** Moves a note into the folder at `path`, creating it. Archived notes leave the archive. */
  async organize(noteId, path) {
    const guid = await this.folderAt(path);
    if (!(await this.moveNote(noteId, guid))) {
      // Made a moment ago (an app's notes_create): its bookmark may still be on its way.
      const note = await lazy.LimaBridge.request("notes.get", { id: noteId }).catch(() => null);
      if (!note || note.trashedAt) throw new Error("That note isn't in your notebook.");
      await this.#insertBookmark(noteId, note.title, guid);
      if (!(await this.moveNote(noteId, guid))) throw new Error("That note isn't in your notebook.");
    }
    this.#forgetArchived(noteId);
    lazy.broadcastToLimaPages("notes.bookmarks");
    return { folder: String(path ?? "").split("/").map(part => part.trim()).filter(Boolean).join("/") || "Notes" };
  }

  async archiveGuid() {
    const saved = Services.prefs.getStringPref(ARCHIVE_PREF, "");
    if (saved && (await lazy.PlacesUtils.bookmarks.fetch(saved))) return saved;
    const folder = await this.createFolder("Archive", await this.defaultFolderGuid());
    Services.prefs.setStringPref(ARCHIVE_PREF, folder.guid);
    return folder.guid;
  }

  #archivedFrom() {
    try { return JSON.parse(Services.prefs.getStringPref(ARCHIVED_FROM_PREF, "{}")) ?? {}; } catch { return {}; }
  }

  #forgetArchived(noteId) {
    const map = this.#archivedFrom();
    if (!(noteId in map)) return;
    delete map[noteId];
    Services.prefs.setStringPref(ARCHIVED_FROM_PREF, JSON.stringify(map));
  }

  async isArchived(noteId) {
    const archive = Services.prefs.getStringPref(ARCHIVE_PREF, "");
    return Boolean(archive) && (await this.noteBookmarks()).some(b => b.noteId === noteId && b.parentGuid === archive);
  }

  /** Out of the way but kept: the note moves to Notes ▸ Archive. */
  async archiveNote(noteId) {
    const [bookmark] = (await this.noteBookmarks()).filter(b => b.noteId === noteId);
    if (!bookmark) throw new Error("That note isn't in your notebook.");
    const archive = await this.archiveGuid();
    if (bookmark.parentGuid === archive) return { archived: true };
    const map = this.#archivedFrom();
    map[noteId] = bookmark.parentGuid;
    Services.prefs.setStringPref(ARCHIVED_FROM_PREF, JSON.stringify(map));
    await this.moveNote(noteId, archive);
    lazy.broadcastToLimaPages("notes.bookmarks");
    return { archived: true };
  }

  /** Back to the folder it was archived from (or Notes if that's gone). */
  async unarchiveNote(noteId) {
    const from = this.#archivedFrom()[noteId];
    const target = from && from !== Services.prefs.getStringPref(ARCHIVE_PREF, "") && (await lazy.PlacesUtils.bookmarks.fetch(from))
      ? from : await this.defaultFolderGuid();
    if (!(await this.moveNote(noteId, target))) throw new Error("That note isn't in your notebook.");
    this.#forgetArchived(noteId);
    lazy.broadcastToLimaPages("notes.bookmarks");
    return { archived: false };
  }

  /** Every note by folder path, for agents organizing them. */
  async outline() {
    const root = await this.defaultFolderGuid();
    const archive = Services.prefs.getStringPref(ARCHIVE_PREF, "");
    const paths = new Map([[root, "Notes"]]);
    const pathOf = async guid => {
      if (paths.has(guid)) return paths.get(guid);
      const folder = await lazy.PlacesUtils.bookmarks.fetch(guid);
      if (!folder) return "Elsewhere";
      const parent = folder.parentGuid && folder.parentGuid !== guid ? await pathOf(folder.parentGuid) : null;
      const path = parent && parent !== "Elsewhere" ? `${parent}/${folder.title}` : this.#folderTitle(folder);
      paths.set(guid, path);
      return path;
    };
    const folders = new Map();
    for (const bookmark of await this.noteBookmarks()) {
      const path = await pathOf(bookmark.parentGuid);
      if (!folders.has(path)) folders.set(path, { folder: path, archive: bookmark.parentGuid === archive, notes: [] });
      folders.get(path).notes.push({ id: bookmark.noteId, title: bookmark.title });
    }
    return [...folders.values()];
  }

  /** Delete from the UI: remove its bookmarks, then trash the note. */
  async trashNote(noteId) {
    this.#setDeleting(noteId, true);
    await this.#removeBookmarksFor(noteId);
    await lazy.LimaBridge.request("notes.trash", { id: noteId });
    this.#setDeleting(noteId, false);
    return true;
  }

  #deleting() {
    try { return new Set(JSON.parse(Services.prefs.getStringPref(PENDING_TRASH_PREF, "[]"))); } catch { return new Set(); }
  }

  #setDeleting(noteId, deleting) {
    const ids = this.#deleting();
    if (ids.has(noteId) === deleting) return;
    if (deleting) ids.add(noteId); else ids.delete(noteId);
    Services.prefs.setStringPref(PENDING_TRASH_PREF, JSON.stringify([...ids]));
  }

  async #finishTrash(noteId) {
    try {
      await lazy.LimaBridge.request("notes.trash", { id: noteId });
    } catch (error) {
      log(`couldn't trash ${noteId}, will retry at startup: ${error.message}`);
      return false;
    }
    this.#setDeleting(noteId, false);
    return true;
  }

  /** The Archive folder and every folder inside it. */
  async #archiveFolders() {
    const archive = Services.prefs.getStringPref(ARCHIVE_PREF, "");
    if (!archive) return new Set();
    const db = await lazy.PlacesUtils.promiseDBConnection();
    const rows = await db.executeCached(
      `WITH RECURSIVE inside(id, guid) AS (
         SELECT id, guid FROM moz_bookmarks WHERE guid = :archive
         UNION ALL
         SELECT b.id, b.guid FROM moz_bookmarks b JOIN inside ON b.parent = inside.id WHERE b.type = 2
       ) SELECT guid FROM inside`, { archive });
    return new Set(rows.map(row => row.getResultByName("guid")));
  }

  /** Search runs in the runtime, which can't see bookmark folders: tell it
   * which notes are archived, however they got there. */
  #scheduleArchiveSync() {
    lazy.clearTimeout(this.#archiveSync);
    this.#archiveSync = lazy.setTimeout(async () => {
      try {
        const folders = await this.#archiveFolders();
        const bookmarks = await this.noteBookmarks();
        const active = new Set(bookmarks.filter(b => !folders.has(b.parentGuid)).map(b => b.noteId));
        const ids = [...new Set(bookmarks.map(b => b.noteId))].filter(id => !active.has(id));
        await lazy.LimaBridge.request("notes.syncArchived", { ids });
      } catch (error) {
        log(`archive sync failed: ${error.message}`);
      }
    }, ARCHIVE_SYNC_DELAY_MS);
  }

  async restoreNote(noteId) {
    lazy.clearTimeout(this.#pendingTrash.get(noteId));
    this.#pendingTrash.delete(noteId);
    this.#setDeleting(noteId, false);
    const note = await lazy.LimaBridge.request("notes.restore", { id: noteId });
    await this.#insertBookmark(note.id, note.title, await this.defaultFolderGuid());
    return note;
  }

  // MARK: Places → notes

  async #onPlacesEvents(events) {
    if (events.some(e => e.type === "bookmark-moved" || noteIdFromURL(e.url) || e.itemType === lazy.PlacesUtils.bookmarks.TYPE_FOLDER)) {
      lazy.broadcastToLimaPages("notes.bookmarks");
      this.#scheduleArchiveSync();
    }
    // Record every deletion in the batch before anything below can wait or fail.
    const theirs = events.filter(event => !this.#ownWrites.delete(`${event.type}:${event.guid}`));
    for (const event of theirs) {
      const noteId = event.type === "bookmark-removed" && noteIdFromURL(event.url);
      if (noteId) this.#setDeleting(noteId, true);
    }
    for (const event of theirs) {
      await this.#onPlacesEvent(event).catch(error => log(`${event.type} failed: ${error}`));
    }
  }

  async #onPlacesEvent(event) {
    switch (event.type) {
      case "bookmark-added": {
        const noteId = noteIdFromURL(event.url);
        if (!noteId) break;
        lazy.clearTimeout(this.#pendingTrash.get(noteId));
        this.#pendingTrash.delete(noteId);
        this.#setDeleting(noteId, false);
        const notes = await lazy.LimaBridge.request("notes.list");
        const note = notes.find(n => n.id === noteId);
        if (note?.trashed) await lazy.LimaBridge.request("notes.restore", { id: noteId });
        if (note && event.title && event.title !== note.title) await this.#setNoteTitle(noteId, event.title);
        break;
      }
      case "bookmark-removed": {
        const noteId = noteIdFromURL(event.url);
        if (!noteId) break;
        // Cut/paste and undo re-add quickly; only trash if no bookmark
        // for this note remains after a short delay.
        lazy.clearTimeout(this.#pendingTrash.get(noteId));
        this.#pendingTrash.set(noteId, lazy.setTimeout(async () => {
          this.#pendingTrash.delete(noteId);
          const remaining = (await this.noteBookmarks()).some(b => b.noteId === noteId);
          if (remaining) this.#setDeleting(noteId, false);
          else if (await this.#finishTrash(noteId)) log(`note ${noteId} moved to trash (bookmark deleted)`);
        }, TRASH_DELAY_MS));
        break;
      }
      case "bookmark-title-changed": {
        const bookmark = await lazy.PlacesUtils.bookmarks.fetch(event.guid);
        const noteId = noteIdFromURL(bookmark?.url?.href);
        if (noteId && event.title) await this.#setNoteTitle(noteId, event.title);
        break;
      }
    }
  }

  async #setNoteTitle(noteId, title) {
    const note = await lazy.LimaBridge.request("notes.get", { id: noteId }).catch(() => null);
    if (!note || note.title === title) return;
    await lazy.LimaBridge.request("notes.apply", { id: noteId, edits: [{ setTitle: { _0: title } }], author: "user" });
  }

  // MARK: Notes → Places

  async #onNoteChanged(note) {
    if (!note?.id || note.trashedAt) return;
    const marks = (await this.noteBookmarks()).filter(b => b.noteId === note.id);
    if (!marks.length) {
      // This event may predate a deletion, so ask for the note as it is now.
      const current = await lazy.LimaBridge.request("notes.get", { id: note.id }).catch(() => null);
      if (!current || current.trashedAt) return;
      await this.#insertBookmark(note.id, note.title, await this.defaultFolderGuid());
      return;
    }
    for (const mark of marks) {
      if (mark.title !== note.title) {
        this.#ownWrites.add(`bookmark-title-changed:${mark.guid}`);
        await lazy.PlacesUtils.bookmarks.update({ guid: mark.guid, title: note.title });
      }
    }
  }

  /** In-flight inserts per note, so concurrent callers (createNote and the
   * notes.changed observer) never create duplicate bookmarks. */
  #inserting = new Map();

  #insertBookmark(noteId, title, parentGuid) {
    if (this.#inserting.has(noteId)) return this.#inserting.get(noteId);
    const task = (async () => {
      if ((await this.noteBookmarks()).some(b => b.noteId === noteId)) return;
      if (this.#deleting().has(noteId)) return;
      const guid = lazy.PlacesUtils.history.makeGuid();
      this.#ownWrites.add(`bookmark-added:${guid}`);
      await lazy.PlacesUtils.bookmarks.insert({ guid, parentGuid, url: noteURL(noteId), title: title || "Untitled" });
      lazy.broadcastToLimaPages("notes.bookmarks");
    })().finally(() => this.#inserting.delete(noteId));
    this.#inserting.set(noteId, task);
    return task;
  }

  async #removeBookmarksFor(noteId) {
    for (const mark of (await this.noteBookmarks()).filter(b => b.noteId === noteId)) {
      this.#ownWrites.add(`bookmark-removed:${mark.guid}`);
      await lazy.PlacesUtils.bookmarks.remove(mark.guid);
    }
  }
}

export const LimaNotesBookmarks = new NotesBookmarks();
