/* Lima's bookmark import (parent process). Finds the browsers on this Mac,
 * reads their bookmarks without ever writing to their files, and adds them
 * to a folder named after the source in the bookmarks toolbar, as one
 * change you can undo. Passwords keep their own path (LimaPasswords).
 *
 * LIMA_IMPORT_HOME replaces the home folder when looking, for tests. */

import {
  BROWSERS, chromiumProfiles, countBookmarks, folderTitle, parseArcSidebar, parseChromium, parseProfilesIni, parseSafari,
  placesTree, planMerge, PLACES_SQL,
} from "resource://lima/ui/bookmark-import.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  Sqlite: "resource://gre/modules/Sqlite.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
});

const ARC_SIDEBAR = "sidebar";
let lastImport = null;

function home() {
  return Services.env.get("LIMA_IMPORT_HOME") || Services.dirsvc.get("Home", Ci.nsIFile).path;
}

// Joins path parts that may hold "/" themselves (PathUtils.join takes one name a
// part). The first part keeps its leading "/", or PathUtils refuses the path.
const join = (first, ...rest) => PathUtils.join(String(first), ...rest.flatMap(part => String(part).split("/").filter(Boolean)));
const at = relative => PathUtils.join(home(), ...relative.split("/"));

/** macOS refuses Safari's files until Lima has Full Disk Access. */
function isPermissionError(error) {
  return error?.name === "NotAllowedError" || /not permitted|permission denied|EPERM|EACCES/i.test(String(error?.message ?? error));
}

async function exists(path) {
  try { return await IOUtils.exists(path); } catch { return false; }
}

async function children(path) {
  try { return (await IOUtils.getChildren(path)).map(child => PathUtils.filename(child)); } catch { return []; }
}

// MARK: Reading each kind

async function readChromium(browser, dir) {
  const file = join(at(browser.root), dir || "", "Bookmarks");
  return parseChromium(await IOUtils.readUTF8(file));
}

async function readArcSidebar(browser) {
  return parseArcSidebar(await IOUtils.readUTF8(at(browser.sidebar)));
}

async function readSafari(browser) {
  return parseSafari(await IOUtils.read(at(browser.file)));
}

/** Reads a copy of places.sqlite (it is locked while that browser runs),
 * with its write-ahead log so recent changes come too. The copy is deleted. */
async function readPlaces(profilePath) {
  const temp = PathUtils.join(PathUtils.tempDir, `lima-import-${Services.uuid.generateUUID().toString().slice(1, 9)}`);
  await IOUtils.makeDirectory(temp);
  try {
    for (const name of ["places.sqlite", "places.sqlite-wal"]) {
      const source = PathUtils.join(profilePath, name);
      if (await exists(source)) await IOUtils.copy(source, PathUtils.join(temp, name));
    }
    const connection = await lazy.Sqlite.openConnection({ path: PathUtils.join(temp, "places.sqlite") });
    try {
      const rows = await connection.execute(PLACES_SQL);
      return placesTree(rows.map(row => ({ id: row.getResultByName("id"), type: row.getResultByName("type"),
        parent: row.getResultByName("parent"), position: row.getResultByName("position"), title: row.getResultByName("title"),
        guid: row.getResultByName("guid"), url: row.getResultByName("url") })));
    } finally { await connection.close(); }
  } finally {
    await IOUtils.remove(temp, { recursive: true, ignoreAbsent: true });
  }
}

async function placesProfiles(browser) {
  const root = at(browser.root);
  let ini;
  try { ini = await IOUtils.readUTF8(PathUtils.join(root, "profiles.ini")); } catch { return []; }
  const own = Services.dirsvc.get("ProfD", Ci.nsIFile).path;
  const found = [];
  for (const profile of parseProfilesIni(ini)) {
    // Firefox also reads a path marked IsRelative=0 that isn't absolute (left by
    // some profile moves) against its own folder; one odd entry never hides the rest.
    let path;
    try { path = profile.relative || !profile.path.startsWith("/") ? join(root, profile.path) : PathUtils.normalize(profile.path); }
    catch { continue; }
    if (path === own || !(await exists(join(path, "places.sqlite")))) continue;
    found.push({ id: path, name: profile.name, path });
  }
  return found;
}

/** The profiles of one browser: [{ id, name, read() }]. */
async function profilesOf(browser) {
  if (browser.kind === "safari") {
    return (await exists(at(browser.file))) ? [{ id: "default", name: "Bookmarks", read: () => readSafari(browser) }] : [];
  }
  if (browser.kind === "places") {
    return (await placesProfiles(browser)).map(profile => ({ id: profile.id, name: profile.name, read: () => readPlaces(profile.path) }));
  }
  const root = at(browser.root);
  const list = [];
  if (browser.sidebar && (await exists(at(browser.sidebar)))) {
    list.push({ id: ARC_SIDEBAR, name: "Sidebar", read: () => readArcSidebar(browser) });
  }
  if (await exists(root)) {
    let state = null;
    try { state = await IOUtils.readUTF8(PathUtils.join(root, "Local State")); } catch {}
    for (const profile of chromiumProfiles(state, ["", ...(await children(root))])) {
      let file;
      try { file = join(root, profile.dir || "", "Bookmarks"); } catch { continue; }
      if (await exists(file)) list.push({ id: profile.dir || "root", name: profile.name, read: () => readChromium(browser, profile.dir) });
    }
  }
  return list;
}

function browserById(id) {
  const browser = BROWSERS.find(entry => entry.id === id);
  if (!browser) throw new Error("Lima doesn't know that browser.");
  return browser;
}

// MARK: Writing to Lima's bookmarks

function placesNode(node) {
  const { PlacesUtils } = lazy;
  return node.children
    ? { type: PlacesUtils.bookmarks.TYPE_FOLDER, title: node.title, children: node.children.map(placesNode) }
    : { url: node.url, title: node.title };
}

async function insert(tree, title) {
  const { PlacesUtils } = lazy;
  const parent = PlacesUtils.bookmarks.toolbarGuid;
  const existing = await PlacesUtils.promiseBookmarksTree(parent, { includeItemIds: false });
  const plan = planMerge(parent, existing?.children ?? [], [{ title, children: tree }]);
  const inserted = [];
  for (const batch of plan.batches) {
    const items = await PlacesUtils.bookmarks.insertTree({ guid: batch.parentGuid, children: batch.children.map(placesNode) },
      { fixupOrSkipInvalidEntries: true, source: PlacesUtils.bookmarks.SOURCES.IMPORT });
    // Removing the top of each batch removes everything under it.
    const tops = new Set(items.filter(item => item.parentGuid === batch.parentGuid).map(item => item.guid));
    inserted.push(...tops);
  }
  const added = countBookmarks(plan.batches.flatMap(batch => batch.children));
  return { added, skipped: plan.skipped, inserted };
}

export const IMPORT_PAGE = "about:lima?view=import";

export const LimaBookmarkImport = {
  /** File → Import (and Help's import item) open Lima's importer instead
   * of Firefox's wizard. Override: Zen's wizard imports poorly. */
  installMenu(win) {
    const doc = win.document;
    for (const id of ["cmd_file_importFromAnotherBrowser", "cmd_help_importFromAnotherBrowser"]) {
      doc.getElementById(id)?.addEventListener("command", event => {
        event.stopPropagation();
        ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs").LimaTabs.openOrFocus(win, IMPORT_PAGE);
      });
    }
    const item = doc.getElementById("menu_importFromAnotherBrowser");
    if (item) {
      item.removeAttribute("data-l10n-id");
      item.setAttribute("label", "Import Bookmarks…");
    }
  },

  /** The browsers found on this Mac, each with its profiles and how many
   * bookmarks each holds. Safari without Full Disk Access says so. */
  async sources() {
    const found = [];
    for (const browser of BROWSERS) {
      const profiles = [];
      let needsAccess = false;
      // One browser Lima can't make sense of is left out, not the whole list.
      let listed = [];
      try { listed = await profilesOf(browser); }
      catch (error) { if (isPermissionError(error)) needsAccess = true; else console.error(`Lima couldn't list ${browser.name}'s profiles`, error); }
      for (const profile of listed) {
        try {
          profiles.push({ id: profile.id, name: profile.name, count: countBookmarks(await profile.read()) });
        } catch (error) {
          if (isPermissionError(error)) needsAccess = true;
          else profiles.push({ id: profile.id, name: profile.name, count: 0, error: "Lima couldn't read these bookmarks." });
        }
      }
      if (profiles.length || needsAccess) found.push({ id: browser.id, name: browser.name, needsAccess, profiles });
    }
    return found;
  },

  /** What importing one profile would do, before anything changes:
   * { add, skip, folder, merges } (merges: the toolbar already has that folder,
   * so new bookmarks join it). */
  async preview(browserId, profileId) {
    const browser = browserById(browserId);
    const profile = (await profilesOf(browser)).find(entry => entry.id === profileId);
    if (!profile) throw new Error(`${browser.name} isn't on this Mac any more.`);
    let tree;
    try { tree = await profile.read(); } catch (error) {
      if (isPermissionError(error)) throw new Error(`Lima needs Full Disk Access to read ${browser.name}'s bookmarks.`);
      throw new Error(`Lima couldn't read ${browser.name}'s bookmarks.`);
    }
    const title = folderTitle(profileId === ARC_SIDEBAR ? `${browser.name} Sidebar` : browser.name);
    const { PlacesUtils } = lazy;
    const existing = (await PlacesUtils.promiseBookmarksTree(PlacesUtils.bookmarks.toolbarGuid, { includeItemIds: false }))?.children ?? [];
    const plan = planMerge(PlacesUtils.bookmarks.toolbarGuid, existing, [{ title, children: tree }]);
    return { add: countBookmarks(plan.batches.flatMap(batch => batch.children)), skip: plan.skipped, folder: title,
      merges: existing.some(node => node.title === title && Array.isArray(node.children)) };
  },

  /** Imports one profile; returns { added, skipped, folder }. */
  async import(win, browserId, profileId) {
    const browser = browserById(browserId);
    const profile = (await profilesOf(browser)).find(entry => entry.id === profileId);
    if (!profile) throw new Error(`${browser.name} isn't on this Mac any more.`);
    let tree;
    try { tree = await profile.read(); } catch (error) {
      if (isPermissionError(error)) throw new Error(`Lima needs Full Disk Access to read ${browser.name}'s bookmarks.`);
      throw new Error(`Lima couldn't read ${browser.name}'s bookmarks.`);
    }
    const title = folderTitle(profileId === ARC_SIDEBAR ? `${browser.name} Sidebar` : browser.name);
    const result = await insert(tree, title);
    lastImport = result.inserted.length ? { inserted: result.inserted, title } : null;
    if (win && !win.closed && result.added) {
      lazy.showToast(win, { title: `${result.added} bookmark${result.added === 1 ? "" : "s"} imported`, detail: browser.name,
        undo: () => this.undo() });
    }
    return { added: result.added, skipped: result.skipped, folder: title, canUndo: !!lastImport };
  },

  /** Removes everything the last import added, in one step. */
  async undo() {
    if (!lastImport) return false;
    const { inserted } = lastImport;
    lastImport = null;
    const { PlacesUtils } = lazy;
    const present = (await Promise.all(inserted.map(guid => PlacesUtils.bookmarks.fetch(guid)))).filter(Boolean);
    for (const item of present.reverse()) await PlacesUtils.bookmarks.remove(item.guid);
    return true;
  },

  /** Opens System Settings → Privacy & Security → Full Disk Access. */
  async openFullDiskAccess() {
    const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
    try {
      await LimaBridge.request("system.openSettings", { pane: "fullDisk" });
    } catch {
      const page = Services.io.newURI("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles");
      Cc["@mozilla.org/uriloader/external-protocol-service;1"].getService(Ci.nsIExternalProtocolService)
        .loadURI(page, Services.scriptSecurityManager.getSystemPrincipal());
    }
  },
};
