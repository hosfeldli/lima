/* The Cookbook, from the browser's side: opening it, listing and searching
 * its recipes, saving a recipe from a page, deleting with Undo, and the
 * one-time move of recipe notes out of the Notebook. The recipes live in
 * the runtime's encrypted store (Cookbook.swift, "cookbook.*" bridge
 * calls); the page is about:lima?view=cookbook (ui/cookbook.js).
 *
 * The interface other parts of Lima use (Lima Search's Cookbook scope and
 * recipe preview, ⌘K commands, Save Recipe):
 *
 *   LimaCookbook.open(win, { recipeId, cookAlong, chapter, query })
 *       Opens the Cookbook (its one tab, reused): the contents; a recipe
 *       (`recipeId`); that recipe in Cook along (`cookAlong: true`); a
 *       chapter's pages (`chapter`); or the contents searched (`query`).
 *       Returns the tab.
 *
 *   await LimaCookbook.list({ query = "", chapter = "", limit = 50 })
 *       Recipes, best match first (newest first with no query):
 *       [{ id, title, chapter, drawing, minutes, servings, yieldText, site,
 *          sourceURL, ingredients: [names], note, savedAt, updatedAt,
 *          cookedAt, matched ("title" | "ingredient" | "chapter" | "note" |
 *          "recent"), url }]. `url` opens it (about:lima?view=cookbook&recipe=…).
 *
 *   await LimaCookbook.get(id)        The whole record, or null (ui/cookbook.sys.mjs has the format).
 *   LimaCookbook.drawing(id)          { id, label, wash: { light, dark }, blob, lines } for a preview.
 *   LimaCookbook.recipeURL(id, { cookAlong })
 *
 * Nothing here leaves this Mac except as sealed sync between your own Macs. */
import { cookingNow, chapterOf, drawingOf, recordFromNote, recordFromRecipe, isRecipeNote, searchRecipes } from "resource://lima/ui/cookbook.sys.mjs";
import { drawing as drawingById } from "resource://lima/ui/cookbook-drawings.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
  LimaRecipeTimers: "resource://lima/LimaRecipeTimers.sys.mjs",
  LimaSync: "resource://lima/LimaSync.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  broadcastToLimaPages: "resource://lima/actors/LimaParent.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

export const COOKBOOK_URL = "about:lima?view=cookbook";
/** "done" once recipe notes moved; "undone" if he undid it (then only the command moves them). */
const MIGRATED_PREF = "lima.cookbook.migrated";
const log = message => Services.console.logStringMessage(`[lima] cookbook: ${message}`);
const call = (method, params) => lazy.LimaBridge.request(method, params);
const validId = id => typeof id === "string" && /^[\w-]{1,80}$/.test(id);

function recipeURL(id, { cookAlong = false } = {}) {
  return `${COOKBOOK_URL}&recipe=${encodeURIComponent(id)}${cookAlong ? "&cook=1" : ""}`;
}

/** Tells the sync a recipe changed (it publishes a few seconds later). */
function changed() {
  try { lazy.LimaSync.publishSoon(); } catch {}
}

async function records() {
  const list = await call("cookbook.list");
  return Array.isArray(list) ? list : [];
}

export const LimaCookbook = {
  COOKBOOK_URL,
  recipeURL,

  open(win, { recipeId = "", cookAlong = false, chapter = "", query = "" } = {}) {
    let url = COOKBOOK_URL;
    if (validId(recipeId)) url = recipeURL(recipeId, { cookAlong });
    else if (chapter) url += `&chapter=${encodeURIComponent(String(chapter).slice(0, 80))}`;
    else if (query) url += `&q=${encodeURIComponent(String(query).slice(0, 120))}`;
    // The Cookbook keeps one tab: a recipe opens in it rather than beside it.
    const tab = [...(win.gBrowser?.tabs ?? [])].find(entry => !entry.closing && String(lazy.tabURL(entry) ?? "").startsWith(COOKBOOK_URL));
    if (tab && lazy.tabURL(tab) !== url) {
      tab.linkedBrowser.loadURI(Services.io.newURI(url), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      win.gBrowser.selectedTab = tab;
      return tab;
    }
    return lazy.LimaTabs.openOrFocus(win, url);
  },

  async list({ query = "", chapter = "", limit = 50 } = {}) {
    let all = await records();
    if (chapter) all = all.filter(record => chapterOf(record) === chapter);
    return searchRecipes(all, String(query ?? ""), { limit: Math.max(1, Math.min(500, Number(limit) || 50)) }).map(({ record, matched }) => ({
      id: record.id, title: record.title, chapter: chapterOf(record), drawing: drawingOf(record),
      minutes: record.recipe?.totalMinutes ?? null, servings: record.recipe?.servings ?? null, yieldText: record.recipe?.yieldText ?? "",
      site: record.recipe?.source?.site ?? "", sourceURL: record.recipe?.source?.url ?? "", ingredients: record.recipe?.ingredientNames ?? [],
      note: String(record.note ?? "").slice(0, 280), savedAt: record.savedAt ?? null, updatedAt: record.updatedAt ?? null, cookedAt: record.cookedAt ?? null,
      matched, url: recipeURL(record.id),
    }));
  },

  async get(id) {
    if (!validId(id)) return null;
    return (await call("cookbook.get", { id })) ?? null;
  },

  drawing(id) {
    const entry = drawingById(id);
    return { id: entry.id, label: entry.label, wash: { ...entry.wash }, blob: entry.blob, lines: [...entry.lines] };
  },

  /** What's in Cook along now, for anything that shows it ({ id, title, step, steps, left } or null). */
  async cookingNow() {
    return cookingNow(lazy.LimaRecipeTimers.list(), await records());
  },

  /** Saves a recipe read from a page (recipe.sys.mjs `recipeFrom`). The same
   * page saved again updates the recipe it made, keeping his notes. */
  async save(recipe) {
    const url = recipe?.source?.url ?? "";
    const existing = url ? (await records()).find(record => record.recipe?.source?.url === url) : null;
    if (existing) {
      const full = await this.get(existing.id);
      const saved = await call("cookbook.put", { recipe: { ...full, title: full.title || recipe.title, recipe: { ...recipe } } });
      changed();
      return { record: saved, updated: true };
    }
    const saved = await call("cookbook.put", { recipe: recordFromRecipe(recipe) });
    changed();
    return { record: saved, updated: false };
  },

  /** Deletes a recipe, with Undo in a toast. */
  async remove(win, id) {
    if (!validId(id)) throw new Error("That recipe isn't in the Cookbook.");
    const removed = await call("cookbook.delete", { id });
    changed();
    if (removed && win) {
      lazy.showToast(win, { title: "Recipe deleted", detail: removed.title ?? "", undo: async () => { await call("cookbook.put", { recipe: removed }); changed(); } });
    }
    return removed;
  },

  /** Notes that are saved recipes: in the Notebook's Recipes folder, or
   * written the way Save Recipe used to write them. [{ note, inRecipes }] */
  async recipeNotes() {
    const bookmarks = await lazy.LimaNotesBookmarks.noteBookmarks();
    const root = await lazy.LimaNotesBookmarks.defaultFolderGuid();
    let recipesFolder = null;
    await lazy.PlacesUtils.bookmarks.fetch({ parentGuid: root }, child => {
      if (!recipesFolder && child.type === lazy.PlacesUtils.bookmarks.TYPE_FOLDER && child.title === "Recipes") recipesFolder = child.guid;
    });
    const out = [];
    for (const id of [...new Set(bookmarks.map(entry => entry.noteId).filter(Boolean))]) {
      const inRecipes = bookmarks.some(entry => entry.noteId === id && entry.parentGuid === recipesFolder);
      let note = null;
      try { note = await call("notes.get", { id }); } catch { continue; }
      if (note && isRecipeNote(note, { inRecipes })) out.push({ note, inRecipes });
    }
    return out;
  },

  /** Moves recipe notes into the Cookbook, once: each becomes a recipe (with
   * its notes, photo and how it was left), and the note goes to the
   * Notebook's Recently Deleted. A toast says how many, with Undo, which puts
   * the notes back in Recipes and takes the recipes out. Later runs do
   * nothing unless `force` (the ⌘K command). Returns { moved, ids }. */
  async migrate(win, { force = false } = {}) {
    const state = Services.prefs.getStringPref(MIGRATED_PREF, "");
    if (!force && state) return { moved: 0, ids: [] };
    if (win && lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return { moved: 0, ids: [] };
    const found = await this.recipeNotes();
    const moved = [];
    for (const { note } of found) {
      const record = recordFromNote(note);
      if (!record) continue;
      try {
        await call("cookbook.put", { recipe: record });
        await lazy.LimaNotesBookmarks.trashNote(note.id);
        moved.push({ id: record.id, note: note.id });
      } catch (error) {
        log(`couldn't move ${note.id}: ${error.message ?? error}`);
      }
    }
    Services.prefs.setStringPref(MIGRATED_PREF, "done");
    if (moved.length) {
      changed();
      try { lazy.broadcastToLimaPages("notes.bookmarks"); } catch {}
      if (win) {
        lazy.showToast(win, { title: `${moved.length} recipe${moved.length === 1 ? "" : "s"} moved to the Cookbook`, detail: "From the Notebook's Recipes",
          actions: [["Open Cookbook", () => this.open(win)]], undo: () => this.undoMigrate(moved) });
      }
    }
    return { moved: moved.length, ids: moved.map(entry => entry.id) };
  },

  /** Puts moved notes back in Recipes and takes their recipes out. */
  async undoMigrate(moved) {
    for (const { id, note } of moved) {
      try {
        await lazy.LimaNotesBookmarks.restoreNote(note);
        await lazy.LimaNotesBookmarks.organize(note, "Recipes");
        await call("cookbook.delete", { id });
      } catch (error) {
        log(`couldn't put back ${note}: ${error.message ?? error}`);
      }
    }
    Services.prefs.setStringPref(MIGRATED_PREF, "undone");
    changed();
  },

  /** Requests from the Cookbook page that need the browser (LimaParent). */
  /** The Cookbook's sync: { paired, on, coverage }. */
  async sync(win, on = null) {
    const { LimaSync } = ChromeUtils.importESModule("resource://lima/LimaSync.sys.mjs");
    const { kindCoverage } = ChromeUtils.importESModule("resource://lima/ui/sync-kinds.sys.mjs");
    let status = await call("sync.status", { quick: true });
    if (!status.paired) return { paired: false, on: false, coverage: "" };
    if (on !== null) {
      status = await call("sync.setKind", { kind: "cookbook", on });
      await LimaSync.syncNow(win);
    }
    const mine = !!status.kinds?.cookbook;
    const summary = await LimaSync.mapSummary(win).catch(() => ({ computers: [] }));
    const computers = (summary.computers ?? []).map(mac => mac.me ? { ...mac, kinds: mine ? ["cookbook"] : [] } : mac);
    return { paired: true, on: mine, others: computers.filter(mac => !mac.me).length, coverage: kindCoverage("cookbook", computers) };
  },

  async handle(win, payload = {}) {
    switch (payload.op) {
      case "remove": return this.remove(win, String(payload.id ?? ""));
      case "migrate": return this.migrate(win, { force: !!payload.force });
      case "cooking": return this.cookingNow();
      // The page saved a recipe itself (cookbook.put): publish it to sync soon.
      case "changed": changed(); return true;
      // Whether the Cookbook syncs with your other Macs, and which have it on;
      // `on` turns it on or off on this Mac (Settings → Sync's own switch).
      case "sync": return this.sync(win, typeof payload.on === "boolean" ? payload.on : null);
      default: throw new Error("Unknown Cookbook request.");
    }
  },
};
