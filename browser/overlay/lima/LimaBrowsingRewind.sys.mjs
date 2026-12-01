/* Browsing Rewind: pages you close are remembered with the space and folder
 * they were in, so they come back where they were (with their back/forward
 * history when Firefox still has the closed tab). Built from the browser's
 * own tab events; private windows are never recorded. Smart Tab Cleanup
 * records what it closes here too, so a cleanup can be undone. */

import { analyze, automaticChanges, protection } from "resource://lima/ui/tab-cleanup.sys.mjs";
import { CATEGORIES, categorize } from "resource://lima/ui/tab-categories.sys.mjs";
import { captureSidebar } from "resource://lima/LimaSidebarMotion.sys.mjs";
import { keepInPlace } from "resource://lima/LimaSidebarLayout.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  placement: "resource://lima/LimaSidebarOrganize.sys.mjs",
  restorePlacement: "resource://lima/LimaSidebarOrganize.sys.mjs",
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
  const entries = pending.splice(0).map(entry => thumbnailAllowed(entry.url) ? entry : { ...entry, thumbnail: null });
  if (entries.length) return lazy.LimaBridge.request("browsing.record", { entries }).catch(() => {});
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
  return { id: uuid(), url, title: tab.label || url, icon: image, thumbnail: thumbnailAllowed(url) && tab.limaThumbnail?.url === url ? tab.limaThumbnail.data : null, at: Date.now(), space: space.id, spaceName: space.name,
    folder: folder?.label ?? null, folderId: folder?.id ?? null, workspaceId: tab.closest?.("zen-folder[lima-workspace]")?.getAttribute("lima-workspace") ?? null,
    reason, groupId };
}

export function record(win, tab, reason, groupId = null) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
  const entry = entryFor(win, tab, reason, groupId);
  if (!entry) return;
  pending.push(entry);
  flushTimer ??= win.setTimeout(flush, 400);
  return entry;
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
const thumbnailAllowed = url => thumbnailsOn() && !excluded(url);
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
    if (data.length <= 60_000 && thumbnailAllowed(url) && lazy.tabURL(tab) === url) {
      tab.limaThumbnail = { url, data };
      // Also kept for this tab's Rewind timeline (its last 40 pages).
      tab.limaPages ??= new Map();
      const page = tab.limaPages.get(url) ?? { at: Date.now() };
      tab.limaPages.delete(url);
      tab.limaPages.set(url, { ...page, data });
      while (tab.limaPages.size > 40) tab.limaPages.delete(tab.limaPages.keys().next().value);
    }
  } catch {}
}

/** When you arrived on each page of a tab (for its timeline). */
function noteVisit(tab, url) {
  if (!/^https?:/.test(url)) return;
  tab.limaPages ??= new Map();
  const page = tab.limaPages.get(url) ?? {};
  tab.limaPages.delete(url);
  tab.limaPages.set(url, { ...page, at: Date.now() });
  while (tab.limaPages.size > 40) tab.limaPages.delete(tab.limaPages.keys().next().value);
}

const HTML_NS = "http://www.w3.org/1999/xhtml";
function h(doc, tag, attrs = {}, ...children) {
  const node = doc.createElementNS(HTML_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child != null) node.append(child);
  return node;
}
function ago(at) {
  if (!at) return "";
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } }
function hue(text) { let n = 0; for (const c of text) n = (n * 31 + c.charCodeAt(0)) % 360; return n; }

/** This tab's history, oldest first: [{index, url, title, current, forward}]. */
function tabHistory(tab) {
  const history = tab.linkedBrowser?.browsingContext?.sessionHistory;
  if (!history) return { stops: [], index: -1 };
  const stops = [];
  for (let i = 0; i < history.count; i++) {
    const entry = history.getEntryAtIndex(i);
    const url = entry.URI?.spec ?? "";
    stops.push({ index: i, url, title: entry.title || hostOf(url), current: i === history.index, forward: i > history.index });
  }
  return { stops, index: history.index };
}

/** The Rewind pop-up: this tab's pages on a scrollable timeline. */
async function openRewindPanel(win, anchor) {
  const doc = win.document;
  const tab = win.gBrowser.selectedTab;
  // A fresh picture of where you are now, so the last stop isn't blank.
  if (!lazy.PrivateBrowsingUtils.isWindowPrivate(win)) await Promise.race([captureThumbnail(win, tab), new Promise(r => win.setTimeout(r, 250))]);
  let panel = doc.getElementById("lima-rewind-panel");
  if (!panel) {
    panel = doc.createXULElement("panel");
    panel.id = "lima-rewind-panel";
    panel.setAttribute("type", "arrow");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Rewind this tab");
    (doc.getElementById("mainPopupSet") ?? doc.documentElement).append(panel);
  }
  const { stops } = tabHistory(tab);
  const pages = tab.limaPages ?? new Map();
  const close = () => panel.hidePopup();
  const go = stop => {
    close();
    if (!stop.current) tab.linkedBrowser.gotoIndex(stop.index);
  };
  const back = stops.filter(stop => !stop.current && !stop.forward).length;
  const card = stop => {
    const page = pages.get(stop.url);
    const host = hostOf(stop.url);
    const shade = hue(host);
    const picture = page?.data && thumbnailAllowed(stop.url)
      ? h(doc, "img", { class: "rw-thumb", src: page.data, alt: "" })
      : h(doc, "div", { class: "rw-thumb rw-blank", style: `--rw-hue:${shade}` }, h(doc, "span", { text: host.slice(0, 1).toUpperCase() }));
    const steps = stop.forward ? `${stop.index - stops.findIndex(item => item.current)} forward` : stop.current ? "" : `${stops.findIndex(item => item.current) - stop.index} back`;
    return h(doc, "button", { class: "rw-stop", "data-current": stop.current || null, "data-forward": stop.forward || null,
      title: `${stop.title}\n${stop.url}`, "aria-label": `${stop.current ? "Current page: " : ""}${stop.title}, ${host}${steps ? `, ${steps}` : ""}`,
      "aria-current": stop.current ? "page" : null, onclick: () => go(stop) },
      h(doc, "div", { class: "rw-frame" }, picture, stop.current ? h(doc, "span", { class: "rw-now", text: "Now" }) : null),
      h(doc, "span", { class: "rw-dot", "aria-hidden": "true" }),
      h(doc, "span", { class: "rw-title", text: stop.title }),
      h(doc, "span", { class: "rw-meta", text: [host, stop.current ? "here" : ago(page?.at)].filter(Boolean).join(" · ") }));
  };
  const strip = h(doc, "div", { class: "rw-strip", role: "list" }, stops.map(stop => h(doc, "div", { role: "listitem", class: "rw-item" }, card(stop))));
  // A vertical wheel scrolls the timeline sideways.
  strip.addEventListener("wheel", event => {
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) { strip.scrollLeft += event.deltaY; event.preventDefault(); }
  }, { passive: false });
  strip.addEventListener("keydown", event => {
    const buttons = [...strip.querySelectorAll(".rw-stop")];
    const at = buttons.indexOf(doc.activeElement);
    const next = event.key === "ArrowLeft" ? at - 1 : event.key === "ArrowRight" ? at + 1 : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : null;
    if (next == null || !buttons[next]) return;
    buttons[next].focus();
    buttons[next].scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
    event.preventDefault();
  });
  const body = h(doc, "div", { class: "rw-panel" },
    h(doc, "div", { class: "rw-head" },
      h(doc, "div", {}, h(doc, "strong", { text: "Rewind this tab" }),
        h(doc, "span", { class: "rw-sub", text: stops.length > 1 ? `${back ? `${back} page${back === 1 ? "" : "s"} back` : "You're at the start"} · ${stops.length} in this tab` : "Nothing to rewind in this tab yet" })),
      h(doc, "button", { class: "rw-link", onclick: () => {
        close();
        import("resource://lima/LimaTabs.sys.mjs").then(({ LimaTabs }) => LimaTabs.openOrFocus(win, "about:lima?view=rewind"));
      } }, "Closed pages →")),
    stops.length ? strip : null);
  panel.replaceChildren(body);
  panel.addEventListener("popupshown", () => {
    const current = strip.querySelector('[data-current]');
    current?.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
    (current ?? strip.querySelector(".rw-stop"))?.focus();
  }, { once: true });
  panel.openPopup(anchor, "bottomleft topleft", 0, 0, false);
}

/** The Rewind button, always just left of Back: this tab's Rewind timeline. */
function addToolbarButton(win) {
  const doc = win.document;
  if (!doc.getElementById("back-button") || doc.getElementById("lima-rewind-button")) return;
  const button = doc.createXULElement("toolbarbutton");
  button.id = "lima-rewind-button";
  button.className = "toolbarbutton-1 chromeclass-toolbar-additional";
  button.setAttribute("label", "Rewind");
  button.setAttribute("tooltiptext", "Rewind this tab: every page it visited");
  button.setAttribute("removable", "false");
  button.setAttribute("overflows", "false");
  button.addEventListener("command", () => openRewindPanel(win, button).catch(error => console.error("Lima rewind", error)));
  // Zen rebuilds the toolbar from its saved layout, which put Rewind at the
  // far end of the row; it goes back to Back's left every time.
  keepInPlace(win, button, () => {
    const back = doc.getElementById("back-button");
    if (!back?.parentNode) return null;
    if (back.previousElementSibling !== button) back.before(button);
    return back.parentNode;
  });
}

export const LimaBrowsingRewind = {
  install(win) {
    if (win.limaRewind) return;
    win.limaRewind = true;
    // Private windows get the tab timeline (no pictures or times); nothing is recorded.
    if (!win.document.documentElement.hasAttribute("lima-mini")) addToolbarButton(win);
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    const mini = win.document.documentElement.hasAttribute("lima-mini");
    win.gBrowser.tabContainer.addEventListener("TabClose", event => {
      const tab = event.target;
      if (tab.hasAttribute("zen-empty-tab")) return;
      // A folder closing takes its tabs with it: they come back together.
      const folder = tab.group?.isZenFolder ? tab.group : null;
      const closingFolder = folder && (folder.removing || !folder.isConnected || folder.hasAttribute("closing"));
      const cleanup = cleanupClosures.get(tab);
      const reason = cleanup ? "cleanup" : tab.hasAttribute("lima-ai") ? "agent" : mini ? "dismissed" : closingFolder ? "folder" : "closed";
      const group = cleanup?.id ?? (closingFolder ? `${folder.id}:${Math.floor(Date.now() / 5000)}` : null);
      const entry = record(win, tab, reason, group);
      if (entry && cleanup) cleanup.closed.push(entry);
    });
    // When you arrived on each page, for the tab's timeline.
    win.gBrowser.addTabsProgressListener({
      onLocationChange(browser, progress, request, location) {
        if (!progress?.isTopLevel) return;
        const tab = win.gBrowser.getTabForBrowser(browser);
        if (tab && location?.spec) noteVisit(tab, location.spec);
      },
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
    return this.restoreEntries(win, all.filter(entry => ids.includes(entry.id)));
  },

  async restoreEntries(win, entries) {
    const closed = (() => { try { return lazy.SessionStore.getClosedTabDataForWindow(win); } catch { return []; } })();
    let opened = null;
    for (const entry of entries.toReversed()) {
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
    if (entries.length) await lazy.LimaBridge.request("browsing.markRestored", { ids: entries.map(entry => entry.id) }).catch(() => {});
    return { restored: entries.length };
  },
};

/* Smart Tab Cleanup: analyze the current space's tabs (tab-cleanup.sys.mjs),
 * apply only the changes you chose, and undo them. */
const cleanups = new WeakMap();
const cleanupClosures = new WeakMap();

/** Pages with a download under way, found by the page it came from. */
let downloadingPages = new Set();
const withoutHash = url => String(url ?? "").replace(/#.*$/, "");
async function refreshDownloads() {
  const list = await lazy.Downloads.getList(lazy.Downloads.ALL);
  downloadingPages = new Set((await list.getAll()).filter(download => !download.stopped || download.hasPartialData && !download.canceled && !download.succeeded)
    .flatMap(({ source }) => [source.url, source.referrerInfo?.originalReferrer?.spec, source.referrerInfo?.computedReferrerSpec])
    .filter(Boolean).map(withoutHash));
}

/** A site may share only its origin as the referrer; then each of its pages counts. */
function isDownloading(url) {
  if (!downloadingPages.size) return false;
  if (downloadingPages.has(withoutHash(url))) return true;
  try { return downloadingPages.has(`${new URL(url).origin}/`); } catch { return false; }
}

function plainTab(win, tab) {
  const url = lazy.tabURL(tab) ?? "";
  const folder = tab.group?.isZenFolder ? tab.group : null;
  const workspaceFolder = tab.closest?.("zen-folder[lima-workspace]");
  const browser = tab.linkedBrowser;
  return {
    id: tabId(tab), url, title: tab.label || url, lastAccessed: tab.lastAccessed || 0, pinned: tab.pinned && !folder, essential: tab.hasAttribute("zen-essential"),
    selected: tab.selected, playing: tab.hasAttribute("soundplaying"), sharing: tab.hasAttribute("sharing"), busy: tab.hasAttribute("busy"),
    agent: tab.hasAttribute("lima-ai") || workspaceFolder?.getAttribute("lima-status") === "working",
    downloading: isDownloading(url), unsavedInput: !!browser?.browsingContext && browser.hasBeforeUnload === true,
    folder: folder?.label ?? null, folderId: folder?.id ?? null,
    workspace: workspaceFolder?.getAttribute("lima-workspace") ?? null,
    workspaceDone: ["done", "completed", "finished"].includes(workspaceFolder?.getAttribute("lima-status") ?? ""),
    unloaded: !tab.linkedPanel || tab.hasAttribute("pending"),
    // Below the bar: not saved, an Essential, or in a folder or split. A
    // group there (the broom's, or yours) is still temporary.
    temporary: !tab.pinned && !tab.hasAttribute("zen-essential") && !tab.splitView &&
      (!tab.group || (!tab.group.isZenFolder && !tab.group.hasAttribute("split-view-group"))),
    grouped: !!tab.group,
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

  /** The broom: cleans up this space's temporary tabs right away, then
   * sorts what's left into a temporary group per category. */
  async tidy(win) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Cleanup works in your normal windows.");
    await refreshDownloads();
    const done = await this.apply(win, automaticChanges(spaceTabs(win).map(tab => plainTab(win, tab))));
    const play = captureSidebar(win);
    const tabs = spaceTabs(win);
    const byId = new Map(tabs.map(tab => [tabId(tab), tab]));
    const sorted = categorize(tabs.map(tab => plainTab(win, tab))).map(([label, list]) => [label, list.map(tab => byId.get(tab.id))]);
    // From right to left, so a tab already put back can be the next one's anchor.
    const before = sorted.flatMap(([, list]) => list).sort((a, b) => b.index - a.index).map(tab => lazy.placement(tab));
    const moved = new Map();
    for (const [label, list] of sorted) {
      const section = list[0].closest(".zen-workspace-normal-tabs-section");
      let group = [...(section?.querySelectorAll("tab-group:not([split-view-group])") ?? [])].find(node => node.label === label);
      if (group) group.addTabs(list);
      else group = win.gBrowser.addTabGroup(list, { label, color: "gray", insertBefore: list[0] });
      for (const tab of list) if (group && tab.group === group) moved.set(tab, group);
    }
    // Loose tabs first, then the categories, always in the same order.
    const section = sorted[0]?.[1][0].closest(".zen-workspace-normal-tabs-section");
    for (const label of section ? CATEGORIES : []) {
      const items = [...section.children].filter(node => node.matches(".tabbrowser-tab:not([zen-empty-tab]), tab-group"));
      const group = items.find(node => node.matches("tab-group:not([split-view-group])") && node.label === label);
      if (group && items.at(-1) !== group) {
        try { win.gBrowser.moveTabAfter(group, items.at(-1)); } catch (error) { Services.console.logStringMessage(`[lima] group order: ${error}`); }
      }
    }
    play();
    const undo = cleanups.get(win)?.get(done.id);
    if (undo) undo.sorted = { before: before.filter(place => moved.has(place.tab)), moved };
    return { ...done, sorted: moved.size, categories: new Set(moved.values()).size };
  },

  /** Closes this space's temporary tabs, except protected ones. Saved tabs,
   * folders, Essentials and Lima's own pages stay. Undo reopens them. */
  async clear(win) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Cleanup works in your normal windows.");
    await refreshDownloads();
    const temporary = spaceTabs(win).map(tab => plainTab(win, tab)).filter(tab => tab.temporary);
    const done = await this.apply(win, temporary.filter(tab => !protection(tab)).map(tab => ({ tabId: tab.id, action: "close" })));
    return { ...done, kept: temporary.length - done.closed };
  },

  /** The web pages Clear would close in one folder or workspace. Other
   * workspaces inside it (and helpers) are left alone, like protected tabs. */
  async clearable(win, folder) {
    await refreshDownloads();
    const owner = folder.closest("zen-folder[lima-workspace]");
    const inside = new Set(folder.allItemsRecursive);
    const tabs = spaceTabs(win).filter(tab => inside.has(tab) && tab.closest("zen-folder[lima-workspace]") === owner)
      .map(tab => plainTab(win, tab)).filter(tab => /^https?:/.test(tab.url));
    return { total: tabs.length, changes: tabs.filter(tab => !protection(tab)).map(tab => ({ tabId: tab.id, action: "close" })) };
  },

  /** Closes them, rechecking each one. The folder itself, notes, chats and
   * files stay. Undo reopens what closed. */
  async clearFolder(win, folder) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Cleanup works in your normal windows.");
    if (!folder?.isConnected) throw new Error("That folder is gone.");
    const { total, changes } = await this.clearable(win, folder);
    const done = await this.apply(win, changes);
    return { ...done, kept: total - done.closed };
  },

  /** Applies the chosen changes; returns an id that undoes them. */
  async apply(win, changes) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Cleanup works in your normal windows.");
    await refreshDownloads();
    const play = captureSidebar(win);
    const byId = new Map(spaceTabs(win).map(tab => [tabId(tab), tab]));
    const id = uuid();
    const undo = { id, folders: [], unloaded: [], closed: [] };
    let grouped = 0;
    const closing = [];
    const acted = new Set();
    const folders = new Map();
    for (const change of changes) {
      const tab = byId.get(change.tabId);
      if (!tab || acted.has(tab) || protection(plainTab(win, tab))) continue;
      acted.add(tab);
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
        if (folder) {
          undo.folders.push(folder.id);
          grouped += tabs.filter(tab => tab.group === folder).length;
        }
      } catch (error) { Services.console.logStringMessage(`[lima] cleanup folder: ${error}`); }
    }
    if (closing.length) {
      for (const tab of closing) cleanupClosures.set(tab, undo);
      try { win.gBrowser.removeTabs(closing, { animate: false, skipPermitUnload: false }); }
      finally { for (const tab of closing) cleanupClosures.delete(tab); }
    }
    // Before waiting for the runtime, so rows never jump first.
    play();
    if (closing.length) await flush();
    if (!cleanups.has(win)) cleanups.set(win, new Map());
    const recent = cleanups.get(win);
    recent.set(id, undo);
    if (recent.size > 30) recent.delete(recent.keys().next().value);
    return { id, closed: undo.closed.length, grouped, unloaded: undo.unloaded.length };
  },

  /** Restore this run's actual changes, keeping group-only undo local. */
  async undo(win, id) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Cleanup works in your normal windows.");
    const recent = cleanups.get(win);
    const undo = recent?.get(id);
    if (!undo) {
      const saved = (await lazy.LimaBridge.request("browsing.list", { limit: 3000 })).filter(entry => entry.groupId === id && !entry.restoredAt);
      return LimaBrowsingRewind.restoreEntries(win, saved);
    }
    let restored = 0;
    const failures = [];
    const play = captureSidebar(win);
    // Last done, first undone. A tab you've since moved stays where you put it.
    for (const place of undo.sorted?.before ?? []) {
      if (!place.tab.isConnected || place.tab.closing || place.tab.group !== undo.sorted.moved.get(place.tab)) continue;
      try { lazy.restorePlacement(win.gBrowser, place); } catch (error) { failures.push(`Ungroup tab: ${error.message ?? error}`); }
    }
    for (const folderId of undo.folders) {
      const folder = win.document.getElementById(folderId);
      if (!folder?.isZenFolder) continue;
      try { await folder.unpackTabs(); } catch (error) { failures.push(`Unpack folder: ${error.message ?? error}`); }
    }
    play();
    const unloaded = new Set(undo.unloaded);
    for (const tab of win.gBrowser.tabs) {
      if (!tab.closing && unloaded.has(tab.limaId) && (!tab.linkedPanel || tab.hasAttribute("pending"))) {
        try { tab.linkedBrowser.reload(); } catch (error) { failures.push(`Reload tab: ${error.message ?? error}`); }
      }
    }
    if (undo.closed.length) {
      // Reopened tabs come back around the one you're on, not in front of it.
      const current = win.gBrowser.selectedTab;
      try { ({ restored } = await LimaBrowsingRewind.restoreEntries(win, undo.closed)); }
      catch (error) { failures.push(`Reopen closed tabs: ${error.message ?? error}`); }
      if (current?.isConnected && !current.closing) win.gBrowser.selectedTab = current;
    }
    recent.delete(id);
    if (failures.length) throw new Error(failures.join(". "));
    return { restored };
  },
};
