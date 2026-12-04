/* Settings → Data & Backup → Delete Data: each kind of data Lima keeps, what
 * it holds now, and deleting that one kind after you confirm. The runtime
 * keeps notes, Browsing Rewind, clipboard history, automation runs and the
 * connected-apps log (data.categories / data.deleteCategory); the browser
 * keeps its caches, recent ⌘K commands and the connected tools' catalog.
 * Export takes each note's Notebook folder along. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaNotesBookmarks: "resource://lima/LimaNotesBookmarks.sys.mjs",
});

/** Names and what deleting each one means, in the order Settings lists them. */
export const CATEGORIES = [
  { id: "notes", title: "Notes", detail: "Every note, the trash included. Lima backs up first, so Restore in Backups brings them back." },
  { id: "timeline", title: "Browsing Rewind", detail: "Closed and cleared pages and their pictures. Your browser History stays." },
  { id: "clipboard", title: "Clipboard History", detail: "Everything Lima kept from what you copied, pinned items included." },
  { id: "automationRuns", title: "Automation History", detail: "When each automation ran and what happened. The automations stay." },
  { id: "mcpActivity", title: "Connected Apps Log", detail: "What apps did through Lima. Their access stays." },
  { id: "caches", title: "Caches", detail: "Copies of pages and images kept to load faster, and the list of connected apps' tools. Nothing you made." },
  { id: "commands", title: "Recent Commands", detail: "The commands ⌘K shows first because you used them lately." },
];

const RUNTIME = new Set(["notes", "timeline", "clipboard", "automationRuns", "mcpActivity"]);

function cacheBytes() {
  return new Promise(resolve => {
    try {
      Services.cache2.asyncGetDiskConsumption({
        onNetworkCacheDiskConsumption: bytes => resolve(bytes),
        QueryInterface: ChromeUtils.generateQI(["nsICacheStorageConsumptionObserver", "nsISupportsWeakReference"]),
      });
    } catch { resolve(0); }
  });
}

function clearCaches() {
  return new Promise(resolve => Services.clearData.deleteData(Ci.nsIClearDataService.CLEAR_ALL_CACHES, () => resolve()));
}

export const LimaDataControls = {
  /** [{ id, title, detail, count?, bytes? }] */
  async categories() {
    const native = await lazy.LimaBridge.request("data.categories").catch(() => []);
    const byId = Object.fromEntries((native ?? []).map(row => [row.id, row]));
    const rows = [];
    for (const category of CATEGORIES) {
      const row = { ...category };
      if (RUNTIME.has(category.id)) Object.assign(row, { count: byId[category.id]?.count ?? null, bytes: byId[category.id]?.bytes ?? null });
      else if (category.id === "caches") row.bytes = await cacheBytes();
      else if (category.id === "commands") row.count = lazy.LimaCommands.recent().length;
      rows.push(row);
    }
    return rows;
  },

  async delete(id) {
    if (RUNTIME.has(id)) return lazy.LimaBridge.request("data.deleteCategory", { category: id });
    if (id === "caches") {
      await clearCaches();
      await IOUtils.remove(lazy.LimaCommands.catalogPath(), { ignoreAbsent: true });
      return { deleted: true };
    }
    if (id === "commands") {
      Services.prefs.clearUserPref("lima.commands.recent");
      return { deleted: true };
    }
    throw new Error("Lima doesn't keep that kind of data.");
  },

  /** Export with each note's Notebook folder ("Work/Clients"). */
  async exportData() {
    const folders = {};
    for (const group of await lazy.LimaNotesBookmarks.outline().catch(() => [])) {
      if (group.archive) continue;
      for (const note of group.notes) folders[note.id] ??= group.folder;
    }
    return lazy.LimaBridge.request("data.export", { folders });
  },

  async handle(payload) {
    const data = payload && typeof payload === "object" ? payload : {};
    switch (data.action) {
      case "categories": return this.categories();
      case "delete": return this.delete(String(data.id ?? ""));
      case "export": return this.exportData();
    }
    throw new Error("Lima doesn't know that data action.");
  },
};
