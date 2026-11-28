/* Browsing Rewind: pages you close are remembered with the space and folder
 * they were in, so they come back where they were (with their back/forward
 * history when Firefox still has the closed tab). Built from the browser's
 * own tab events; private windows are never recorded. Smart Tab Cleanup
 * records what it closes here too, so a cleanup can be undone. */

import { analyze } from "resource://lima/ui/tab-cleanup.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  preserveFolderDisclosure: "resource://lima/LimaFolderDisclosure.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const uuid = () => Services.uuid.generateUUID().toString().slice(1, -1);
const pending = [];
let flushTimer = null;
function flush() {
  flushTimer = null;
  const entries = pending.splice(0);
  if (entries.length) lazy.LimaBridge.request("browsing.record", { entries }).catch(() => {});
}

function spaceOf(win, tab) {
  const id = tab.getAttribute("zen-workspace-id") || null;
  let name = null;
  try { name = id ? win.gZenWorkspaces?.getWorkspaceFromId?.(id)?.name ?? null : null; } catch {}
  return { id, name };
}

function entryFor(win, tab, reason, groupId = null) {
  const url = lazy.tabURL(tab) ?? "";
  if (!/^https?:/.test(url)) return null;
  const space = spaceOf(win, tab);
  const folder = tab.group?.isZenFolder ? tab.group : null;
  const image = typeof tab.image === "string" && tab.image.startsWith("data:image/") && tab.image.length < 8000 ? tab.image : null;
  return { id: uuid(), url, title: tab.label || url, icon: image, thumbnail: tab.limaThumbnail?.url === url ? tab.limaThumbnail.data : null, at: Date.now(), space: space.id, spaceName: space.name,
    folder: folder?.label ?? null, folderId: folder?.id ?? null, workspaceId: tab.closest?.("zen-folder[lima-workspace]")?.getAttribute("lima-workspace") ?? null,
    reason, groupId };
}

export function record(win, tab, reason, groupId = null) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
  const entry = entryFor(win, tab, reason, groupId);
  if (!entry) return;
  pending.push(entry);
  flushTimer ??= win.setTimeout(flush, 400);
}

/** A stable id for a tab while it's open. */
export function tabId(tab) {
  if (!tab.limaId) tab.limaId = uuid();
  return tab.limaId;
}

/* Thumbnails: a small picture of a page as you leave it (or once it has
 * loaded), kept with its tab and saved only if you close it. Never for
 * private windows, sign-in, checkout, bank, mail or health pages, or sites
 * you exclude; Browsing Rewind's page turns them off. */
const SENSITIVE = /(log-?in|sign-?in|signin|auth|account|password|checkout|payment|billing|wallet|bank|banking|mail\.|webmail|inbox|health|patient|medical|tax)/i;
export const thumbnailsOn = () => Services.prefs.getBoolPref("lima.rewind.thumbnails", true);
function excluded(url) {
  if (SENSITIVE.test(url)) return true;
  let host = "";
  try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { return true; }
  return Services.prefs.getStringPref("lima.rewind.thumbnailExclusions", "").split(",").map(item => item.trim().replace(/^www\./, "")).filter(Boolean)
    .some(item => host === item || host.endsWith(`.${item}`));
}
async function captureThumbnail(win, tab) {
  try {
    if (!thumbnailsOn() || tab.closing || !tab.linkedPanel) return;
    const url = lazy.tabURL(tab) ?? "";
    if (!/^https?:/.test(url) || excluded(url)) { tab.limaThumbnail = null; return; }
    const browser = tab.linkedBrowser;
    const global = browser?.browsingContext?.currentWindowGlobal;
    const width = browser.clientWidth || 1200, height = browser.clientHeight || 800;
    if (!global || width < 50) return;
    const scale = 240 / width;
    const bitmap = await global.drawSnapshot(new win.DOMRect(0, 0, width, Math.min(height, width * 0.625)), scale, "white");
    const canvas = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close?.();
    const data = canvas.toDataURL("image/jpeg", 0.6);
    if (data.length <= 60_000) tab.limaThumbnail = { url, data };
  } catch {}
}

/** The ⏪ button beside Back: Browsing Rewind, one click away. */
function addToolbarButton(win) {
  const doc = win.document;
  const back = doc.getElementById("back-button");
  if (!back || doc.getElementById("lima-rewind-button")) return;
  const button = doc.createXULElement("toolbarbutton");
  button.id = "lima-rewind-button";
  button.className = "toolbarbutton-1 chromeclass-toolbar-additional";
  button.setAttribute("label", "Browsing Rewind");
  button.setAttribute("tooltiptext", "Browsing Rewind: pages you closed (⇧⌘H)");
  button.addEventListener("command", () => {
    import("resource://lima/LimaTabs.sys.mjs").then(({ LimaTabs }) => LimaTabs.openOrFocus(win, "about:lima?view=rewind"));
  });
  back.after(button);
}

export const LimaBrowsingRewind = {
  install(win) {
    if (win.limaRewind || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    win.limaRewind = true;
    if (!win.document.documentElement.hasAttribute("lima-mini")) addToolbarButton(win);
    const mini = win.document.documentElement.hasAttribute("lima-mini");
    win.gBrowser.tabContainer.addEventListener("TabClose", event => {
      const tab = event.target;
      if (tab.hasAttribute("zen-empty-tab")) return;
      // A folder closing takes its tabs with it: they come back together.
      const folder = tab.group?.isZenFolder ? tab.group : null;
      const closingFolder = folder && (folder.removing || !folder.isConnected || folder.hasAttribute("closing"));
      const reason = win.limaCleanupGroup ? "cleanup" : tab.hasAttribute("lima-ai") ? "agent" : mini ? "dismissed" : closingFolder ? "folder" : "closed";
      const group = win.limaCleanupGroup ?? (closingFolder ? `${folder.id}:${Math.floor(Date.now() / 5000)}` : null);
      record(win, tab, reason, group);
    });
    // Thumbnails as you leave a tab, and once the tab you're on has loaded.
    win.gBrowser.tabContainer.addEventListener("TabSelect", event => {
      const previous = event.detail?.previousTab;
      if (previous) captureThumbnail(win, previous);
    });
    win.gBrowser.tabContainer.addEventListener("TabAttrModified", event => {
      const tab = event.target;
      if (tab.selected && event.detail?.changed?.includes("busy") && !tab.hasAttribute("busy")) win.setTimeout(() => captureThumbnail(win, tab), 1200);
    });
    // Dismissing Mini Lima closes its window, not its tabs one by one.
    if (mini) win.addEventListener("unload", () => {
      for (const tab of win.gBrowser.tabs) record(win, tab, "dismissed");
      flush();
    }, { once: true });
  },

  /** Reopens entries where they were: the same space and folder, with the
   * closed tab's history when Firefox still has it. */
  async restore(win, ids) {
    const all = await lazy.LimaBridge.request("browsing.list", { limit: 3000 });
    const entries = all.filter(entry => ids.includes(entry.id));
    const closed = (() => { try { return lazy.SessionStore.getClosedTabDataForWindow(win); } catch { return []; } })();
    let opened = null;
    for (const entry of entries.reverse()) {
      let tab = null;
      const index = closed.findIndex(item => item.state?.entries?.at?.(item.state.index - 1)?.url === entry.url || item.state?.entries?.some?.(step => step.url === entry.url));
      if (index >= 0) {
        try { tab = lazy.SessionStore.undoCloseTab(win, index); closed.splice(index, 1); } catch { tab = null; }
      }
      tab ??= win.gBrowser.addTab(entry.url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}), inBackground: true });
      try { if (entry.space && tab.getAttribute("zen-workspace-id") !== entry.space) win.gZenWorkspaces?.moveTabToWorkspace?.(tab, entry.space); } catch {}
      const folder = entry.folderId && win.document.getElementById(entry.folderId);
      if (folder?.isZenFolder) { try { lazy.preserveFolderDisclosure(folder, () => folder.addTabs([tab])); } catch {} }
      opened ??= tab;
    }
    if (opened) win.gBrowser.selectedTab = opened;
    await lazy.LimaBridge.request("browsing.markRestored", { ids }).catch(() => {});
    return { restored: entries.length };
  },
};

/* Smart Tab Cleanup: analyze the current space's tabs (tab-cleanup.sys.mjs),
 * apply only the changes you chose, and undo them. */
const cleanups = new Map();

function plainTab(win, tab) {
  const url = lazy.tabURL(tab) ?? "";
  const folder = tab.group?.isZenFolder ? tab.group : null;
  const workspaceFolder = tab.closest?.("zen-folder[lima-workspace]");
  return {
    id: tabId(tab), url, title: tab.label || url, lastAccessed: tab.lastAccessed || 0, pinned: tab.pinned && !folder, essential: tab.hasAttribute("zen-essential"),
    selected: tab.selected, playing: tab.hasAttribute("soundplaying"), sharing: tab.hasAttribute("sharing"), busy: tab.hasAttribute("busy"),
    agent: tab.hasAttribute("lima-ai") || workspaceFolder?.getAttribute("lima-status") === "working",
    downloading: false, unsavedInput: tab.linkedBrowser?.hasBeforeUnload === true,
    folder: folder?.label ?? null, folderId: folder?.id ?? null,
    workspace: workspaceFolder?.getAttribute("lima-workspace") ?? null,
    workspaceDone: ["done", "completed", "finished"].includes(workspaceFolder?.getAttribute("lima-status") ?? ""),
    unloaded: !tab.linkedPanel || tab.hasAttribute("pending"),
  };
}

function spaceTabs(win) {
  const active = win.gZenWorkspaces?.activeWorkspace;
  return [...win.gBrowser.tabs].filter(tab => !tab.closing && !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab")
    && (!active || tab.getAttribute("zen-workspace-id") === active || tab.hasAttribute("zen-essential")));
}

export const LimaTabCleanup = {
  analyze(win) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Cleanup works in your normal windows.");
    const tabs = spaceTabs(win);
    const result = analyze(tabs.map(tab => plainTab(win, tab)));
    // An unloaded inactive tab is already unloaded.
    const unloaded = new Set(tabs.filter(tab => !tab.linkedPanel || tab.hasAttribute("pending")).map(tabId));
    for (const suggestion of result.suggestions) suggestion.changes = suggestion.changes.filter(change => !(change.action === "unload" && unloaded.has(change.tabId)));
    result.suggestions = result.suggestions.filter(suggestion => suggestion.changes.length);
    let spaceName = null;
    try { spaceName = win.gZenWorkspaces?.getWorkspaceFromId?.(win.gZenWorkspaces.activeWorkspace)?.name ?? null; } catch {}
    return { ...result, space: spaceName };
  },

  /** Applies the chosen changes; returns an id that undoes them. */
  apply(win, changes) {
    const byId = new Map(spaceTabs(win).map(tab => [tabId(tab), tab]));
    const id = uuid();
    const undo = { folders: [], unloaded: [] };
    const closing = [];
    const folders = new Map();
    for (const change of changes) {
      const tab = byId.get(change.tabId);
      if (!tab || tab.selected || tab.pinned && !tab.group) continue;
      if (change.action === "close") closing.push(tab);
      else if (change.action === "unload") { try { if (win.gBrowser.discardBrowser(tab)) undo.unloaded.push(change.tabId); } catch {} }
      else if (change.action === "group" && change.destination) {
        if (!folders.has(change.destination)) folders.set(change.destination, []);
        folders.get(change.destination).push(tab);
      }
    }
    for (const [label, tabs] of folders) {
      try {
        const folder = win.gZenFolders.createFolder(tabs, { label, collapsed: true });
        if (folder) undo.folders.push(folder.id);
      } catch (error) { Services.console.logStringMessage(`[lima] cleanup folder: ${error}`); }
    }
    if (closing.length) {
      win.limaCleanupGroup = id;
      try { win.gBrowser.removeTabs(closing, { animate: false, skipPermitUnload: false }); } finally { win.limaCleanupGroup = null; }
      flush();
    }
    cleanups.set(id, undo);
    return { id, closed: closing.length, grouped: [...folders.values()].flat().length, unloaded: undo.unloaded.length };
  },

  /** Reopens what a cleanup closed (where it was) and ungroups its folders. */
  async undo(win, id) {
    const undo = cleanups.get(id);
    const entries = (await lazy.LimaBridge.request("browsing.list", { limit: 3000 })).filter(entry => entry.groupId === id && !entry.restoredAt);
    if (entries.length) await LimaBrowsingRewind.restore(win, entries.map(entry => entry.id));
    for (const folderId of undo?.folders ?? []) {
      const folder = win.document.getElementById(folderId);
      if (!folder?.isZenFolder) continue;
      // Zen's own "Unpack folder": the tabs stay, the folder goes.
      try { await folder.unpackTabs(); } catch (error) { Services.console.logStringMessage(`[lima] cleanup undo: ${error}`); }
    }
    cleanups.delete(id);
    return { restored: entries.length };
  },
};
