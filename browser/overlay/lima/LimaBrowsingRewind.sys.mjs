import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { matchesFolderRule } from "resource://lima-ui/folder-rules.sys.mjs";
/* Browsing Rewind: pages you close are remembered with the space and folder
 * they were in, so they come back where they were (with their back/forward
 * history when Firefox still has the closed tab). Built from the browser's
 * own tab events; private windows are never recorded. Smart Tab Cleanup
 * records what it closes here too, so a cleanup can be undone. */

import { analyze, automaticChanges, changeKey, isBlankTab, protection } from "resource://lima/ui/tab-cleanup.sys.mjs";
import { categorize, movable } from "resource://lima/ui/tab-categories.sys.mjs";
import { captureSidebar } from "resource://lima/LimaSidebarMotion.sys.mjs";
import { callProtection } from "resource://lima/LimaCallProtection.sys.mjs";
import { keepInPlace } from "resource://lima/LimaSidebarLayout.sys.mjs";
import { contents, describeGroup, parentOf, placeOf, putAt, remakeFolder, removeEmptyFolder, rowKey, rowsByKey, tabId, whereabouts } from "resource://lima/LimaSidebarPlaces.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  flashRuleFolder: "resource://lima/LimaFolderRules.sys.mjs",
  matchingRules: "resource://lima/LimaFolderRules.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  preserveFolderDisclosure: "resource://lima/LimaFolderDisclosure.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const uuid = () => Services.uuid.generateUUID().toString().slice(1, -1);
const pending = [];
let flushTimer = null;
let writing = Promise.resolve();
function flush() {
  flushTimer = null;
  if (!pending.length) return writing;
  const entries = pending.splice(0).map(entry => thumbnailAllowed(entry.url) ? entry : { ...entry, thumbnail: null });
  async function write() {
    // Bound the frame even if every page has a recovery snapshot.
    for (let start = 0; start < entries.length; start += 12) {
      await lazy.LimaBridge.request("browsing.record", { entries: entries.slice(start, start + 12) });
    }
  }
  const result = writing.then(write);
  writing = result.catch(error => Services.console.logStringMessage(`[lima] browsing record: ${error}`));
  return writing;
}

function spaceOf(win, tab) {
  const id = tab.getAttribute("zen-workspace-id") || null;
  let name = null;
  name = LimaZen.spaceName(win, id);
  return { id, name };
}

function entryFor(win, tab, reason, groupId = null) {
  const url = lazy.tabURL(tab) ?? "";
  if (!/^https?:/.test(url)) return null;
  const space = spaceOf(win, tab);
  const folder = tab.group?.isZenFolder ? tab.group : null;
  const image = typeof tab.image === "string" && tab.image.startsWith("data:image/") && tab.image.length < 8000 ? tab.image : null;
  return { id: uuid(), url, title: tab.label || url, icon: image, thumbnail: thumbnailAllowed(url) && tab.limaThumbnail?.url === url ? tab.limaThumbnail.data : null, at: Date.now(), space: space.id, spaceName: space.name,
    folder: folder?.label ?? null, folderId: folder?.id ?? null,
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
export const thumbnailAllowed = url => thumbnailsOn() && !excluded(url);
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
      // The same tab closing in Zen's other windows was already recorded.
      if (!cleanup && closingNow.has(lazy.SessionStore.getCustomTabValue(tab, CLOSED_BY))) return;
      const reason = cleanup ? cleanup.reason : tab.hasAttribute("lima-ai") ? "agent" : mini ? "dismissed" : closingFolder ? "folder" : "closed";
      const group = cleanup?.id ?? (closingFolder ? `${folder.id}:${Math.floor(Date.now() / 5000)}` : null);
      const entry = record(win, tab, reason, group);
      if (entry && cleanup) cleanup.entries.set(tab, entry);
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

  /** Reopens entries in the current window, keeping the original folder and
   * the closed tab's history when Firefox still has it. */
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
      LimaZen.moveTabToSpace(win, tab, LimaZen.activeSpaceId(win));
      const folder = entry.folderId && win.document.getElementById(entry.folderId);
      if (folder?.isZenFolder) { try { lazy.preserveFolderDisclosure(folder, () => folder.addTabs([tab])); } catch {} }
      opened ??= tab;
    }
    if (opened) win.gBrowser.selectedTab = opened;
    if (entries.length) await lazy.LimaBridge.request("browsing.markRestored", { ids: entries.map(entry => entry.id) }).catch(() => {});
    return { restored: entries.length };
  },
};

/* Smart Tab Cleanup: review tabs in the current window or a folder,
 * apply only what you choose, and undo it.
 *
 * Each run remembers what it changed and how it left things. Undo puts back
 * only what is still the way the run left it, so it never replaces a change
 * you've made since. Anything that fails stays in the run, to try again. */
const cleanups = new WeakMap();
const cleanupClosures = new WeakMap();
/** Marks a closed tab, so Undo can tell if you've already reopened it. */
const CLOSED_BY = "lima-cleanup";
const closingNow = new Set();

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

/** The same tab in every window. Zen shows it in all of them, but its page,
 * and whether you're using it, belong to just one. */
function copiesOf(tab) {
  const copies = [tab];
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(tab.documentGlobal)) return copies;
  for (const other of tab.id ? Services.wm.getEnumerator("navigator:browser") : []) {
    const copy = other !== tab.documentGlobal && !other.closed && !lazy.PrivateBrowsingUtils.isWindowPrivate(other) && other.document.getElementById(tab.id);
    if (copy?.localName === "tab" && !copy.closing) copies.push(copy);
  }
  return copies;
}
const isLoaded = tab => !!tab.linkedPanel && !tab.hasAttribute("pending");

function tabHasInput(state) {
  const form = state?.formdata;
  return !!(form && (Object.keys(form.id ?? {}).length || Object.keys(form.xpath ?? {}).length ||
    form.innerHTML || form.children?.some(child => tabHasInput({ formdata: child }))));
}

function plainTab(win, tab, includeState = false) {
  const copies = copiesOf(tab);
  const has = name => copies.some(copy => copy.hasAttribute(name));
  const url = lazy.tabURL(copies.find(isLoaded) ?? tab) ?? "";
  const folder = tab.group?.isZenFolder ? tab.group : null;
  const page = copies.find(isLoaded) ?? tab;
  let state;
  if (includeState) {
    try { state = JSON.parse(lazy.SessionStore.getTabState(page)); } catch {}
  }
  const entry = state?.entries?.[state.index - 1];
  const historyState = entry?.structuredCloneState;
  const playing = has("soundplaying") || copies.some(copy =>
    isLoaded(copy) && copy.linkedBrowser?.browsingContext?.mediaController?.isPlaying === true);
  const calls = copies.map(copy => callProtection(copy));
  return {
    id: tabId(tab), url, title: tab.label || url, lastAccessed: Math.max(...copies.map(copy => copy.lastAccessed || 0)), pinned: tab.pinned && !folder, essential: tab.hasAttribute("zen-essential"),
    synced: copies.length > 1, selected: copies.some(copy => copy.selected), playing, sharing: calls.includes("active"),
    recentCall: calls.includes("recent"), busy: has("busy"),
    split: !!tab.group?.hasAttribute("split-view-group"), live: !!folder?.isLiveFolder || tab.hasAttribute("zen-live-folder-item-id"),
    downloading: isDownloading(url), applicationState: historyState || state?.storage ? [historyState ?? null, state?.storage ?? null] : null,
    // Text you typed, as Firefox saves it. (Many sites listen for
    // beforeunload without anything to lose, so that alone isn't input; a
    // page that does have something asks as it closes.)
    unsavedInput: tabHasInput(state),
    folder: folder?.label ?? null, folderId: folder?.id ?? null, renamed: typeof tab.zenStaticLabel === "string" && !!tab.zenStaticLabel,
    keptFolder: !!folder && isKept(folder),
    containerId: Number(tab.getAttribute("usercontextid")) || 0,
    privateBrowsingId: lazy.PrivateBrowsingUtils.isWindowPrivate(win) ? 1 : 0,
    // Only this window can unload its own copy.
    unloaded: !isLoaded(tab),
    // Below the bar: not saved, an Essential, or in a folder or split. A
    // group there (the broom's, or yours) is still temporary.
    temporary: !tab.pinned && !tab.hasAttribute("zen-essential") && !tab.splitView &&
      (!tab.group || (!tab.group.isZenFolder && !tab.group.hasAttribute("split-view-group"))),
    grouped: !!tab.group,
    // A group the broom made (and you haven't renamed) is the broom's to tidy.
    automatic: !!tab.group && !tab.group.isZenFolder && tab.group.getAttribute("lima-automatic-group") === tab.group.label,
    arranged: isArranged(tab),
    blank: !tab.selected && isBlankTab({ url, historyLength: url && !/^about:(blank|newtab|home|privatebrowsing)$/.test(url) ? 2 : historyLength(tab) }),
  };
}

/** Tabs you moved by hand. Cleanup never touches them; the mark lasts with
 * the tab, across restarts. */
const ARRANGED = "lima-arranged";
export function isArranged(tab) {
  if (tab.limaArranged) return true;
  try { return lazy.SessionStore.getCustomTabValue(tab, ARRANGED) === "1"; } catch { return false; }
}
export function markArranged(tabs) {
  for (const tab of tabs) {
    if (!tab?.isConnected || tab.closing || tab.limaArranged) continue;
    tab.limaArranged = true;
    try { lazy.SessionStore.setCustomTabValue(tab, ARRANGED, "1"); } catch {}
  }
}

/** How many pages a tab has been to, read only for blank-looking tabs. */
function historyLength(tab) {
  if (isLoaded(tab)) return tab.linkedBrowser?.browsingContext?.sessionHistory?.count ?? 1;
  try { return JSON.parse(lazy.SessionStore.getTabState(tab)).entries?.length ?? 1; } catch { return 1; }
}

/** The rows of the scope, for Review Cleanup's before-and-after view:
 * pinned tabs and folders, then temporary tabs and groups. */
function sidebarLayout(win, folder) {
  const tabsIn = group => [...group.querySelectorAll(".tabbrowser-tab")].filter(tab => !tab.closing && !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab"));
  const row = node => node.localName === "tab"
    ? { id: tabId(node), title: node.label, icon: node.getAttribute("image") || null, unloaded: !isLoaded(node) }
    : { id: node.id, label: String(node.label ?? ""), kind: node.isZenFolder ? "folder" : node.hasAttribute("split-view-group") ? "split" : "group",
        tabs: tabsIn(node).map(row) };
  if (folder) return [{ id: "folder", label: String(folder.label ?? ""), rows: contents(folder).map(row) }];
  const space = LimaZen.activeSpace(win);
  if (!space) return [];
  return [{ id: "pinned", label: "Pinned", rows: contents(space.pinnedTabsContainer).filter(node => !node.hasAttribute?.("zen-essential")).map(row) },
    { id: "tabs", label: "Tabs", rows: contents(space.tabsContainer).map(row) }];
}

function spaceTabs(win) {
  return [...win.gBrowser.tabs].filter(tab => !tab.closing && !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab")
    && LimaZen.inActiveSpace(win, tab));
}

/** An explicitly reviewed merge can include ordinary permanent folders.
 * Live folders and any folder that contains one keep their managed layout. */
const isKept = folder => !!folder.isLiveFolder || [...folder.querySelectorAll("zen-folder")].some(child => child.isLiveFolder);

function plainFolder(folder) {
  const items = contents(folder);
  const parent = folder.group?.isZenFolder ? folder.group : null;
  return { id: folder.id, label: String(folder.label ?? ""), parent: parent?.id ?? null, parentLabel: parent ? String(parent.label ?? "") : null,
    kept: isKept(folder),
    // A split view counts as one page.
    tabs: items.filter(item => !item.isZenFolder).map(item => item.localName === "tab" ? tabId(item) : item.id),
    folders: items.filter(item => item.isZenFolder).map(item => item.id) };
}


/** The web page you were on before opening one of Lima's own pages. */
const lastPage = win => spaceTabs(win).filter(tab => /^https?:/.test(lazy.tabURL(tab) ?? ""))
  .sort((a, b) => b.selected - a.selected || (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];

/** The scopes to choose from: this window and each folder around the page. */
function scopesFor(win, id) {
  const chosen = id && win.document.getElementById(id);
  const around = chosen?.isZenFolder && chosen.closest("zen-workspace")?.id === LimaZen.activeSpaceId(win) ? chosen : null;
  const start = around ?? (lastPage(win)?.group?.isZenFolder ? lastPage(win).group : null);
  const scopes = [];
  for (let folder = start; folder?.isZenFolder; folder = folder.group) {
    scopes.unshift({ id: folder.id, label: String(folder.label ?? ""), kind: "folder" });
  }
  scopes.unshift({ id: null, label: "Current window", kind: "window" });
  return { scopes, around };
}

function folderTabs(win, folder) {
  return spaceTabs(win).filter(tab => folder.contains(tab));
}

function analyzeScope(win, id, includeState = false) {
  const folder = id && win.document.getElementById(id);
  if (id && !folder?.isZenFolder) throw new Error("That folder is gone.");
  const space = LimaZen.activeSpace(win);
  const tabs = folder ? folderTabs(win, folder) : spaceTabs(win);
  // A folder that is the scope itself stays; only what's in it is tidied.
  const folders = [...(folder ?? space)?.querySelectorAll("zen-folder") ?? []];
  return { tabs, result: analyze(tabs.map(tab => plainTab(win, tab, includeState)), { folders: folders.map(plainFolder) }) };
}

function notPrivate(win) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Cleanup works in your normal windows.");
}

/** Saves each page's latest history and scroll position, for up to a second. */
async function savePages(win, tabs) {
  const flush = win.gBrowser.TabStateFlusher?.flush;
  const open = tabs.flatMap(copiesOf).filter(isLoaded);
  if (!flush || !open.length) return;
  // Short, so the broom answers at once; Firefox's saved state is at most
  // a moment older without it.
  await Promise.race([Promise.allSettled(open.map(tab => tab.documentGlobal.gBrowser.TabStateFlusher.flush(tab.linkedBrowser))),
    new Promise(resolve => win.setTimeout(resolve, 250))]);
}

const SUMMARY = { close: "closed", archive: "archived", unload: "unloaded", group: "grouped", file: "filed", rename: "renamed",
  removeFolder: "removed", mergeFolder: "combined", unwrapFolder: "combined", flattenFolder: "combined" };
const nothingDone = () => Object.fromEntries(Object.values(SUMMARY).map(name => [name, 0]));

/** A new run. `nodes` are all the rows it may move, recorded before any of
 * them does, so each one's neighbours are the original ones. */
function startRun(nodes) {
  const rows = [...new Set(nodes)].sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1);
  const around = new Set();
  for (const row of rows) {
    if (row.isZenFolder) around.add(row);
    for (let group = parentOf(row); group; group = parentOf(group)) around.add(group);
  }
  return {
    id: uuid(), at: Date.now(), changed: false, places: rows.map(placeOf),
    start: new Map(rows.map(row => [rowKey(row), whereabouts(row)])), moved: new Map(), shifted: new Map(),
    groups: new Map([...around].map(group => [group.id, describeGroup(group)])), open: new Map(),
    removed: [], created: [], closed: [], unloaded: [], renamed: [], closures: null,
  };
}

/** A folder or group that's there, not one Zen is still animating away. */
function liveGroup(win, id) {
  const group = id && win.document.getElementById(id);
  return group?.isConnected && (group.isZenFolder || contents(group).length) ? group : null;
}

const rowBefore = node => placeOf(node).after[0] ?? null;

/** Records how the run left things, for Undo to compare with. */
function finishRun(win, run) {
  const rows = rowsByKey(win);
  run.open = new Map([...run.groups.keys()].map(id => [id, liveGroup(win, id)?.collapsed]));
  run.moved = new Map([...run.start].filter(([key, where]) => rows.has(key) && whereabouts(rows.get(key)) !== where)
    .map(([key]) => [key, whereabouts(rows.get(key))]));
  run.changed = run.moved.size > 0 || ["shifted", "removed", "created", "closed", "unloaded", "renamed"].some(name => (run[name].size ?? run[name].length) > 0);
  if (!cleanups.has(win)) cleanups.set(win, new Map());
  const recent = cleanups.get(win);
  recent.set(run.id, run);
  if (recent.size > 30) recent.delete(recent.keys().next().value);
}

/** A page's history, scroll position and form text, from its own window. */
function pageState(tab) {
  const state = JSON.parse(lazy.SessionStore.getTabState(tab));
  return Object.fromEntries(["entries", "index", "scroll", "formdata", "storage", "image"].filter(name => name in state).map(name => [name, state[name]]));
}

/** Closes tabs, keeping what Undo needs to bring each one back as it was. */
function closeTabs(win, run, tabs, reason, { force = false } = {}) {
  if (!tabs.length) return 0;
  run.closures = { id: run.id, reason, entries: new Map() };
  const saved = new Map();
  for (const tab of tabs) {
    const copies = copiesOf(tab);
    // A call is never closed. Clear All (`force`) still clears a page whose
    // call has just ended; Cleanup waits out the grace period.
    if (copies.some(copy => force ? callProtection(copy) === "active" : callProtection(copy))) continue;
    const key = rowKey(tab);
    const mark = `${run.id}:${key}`;
    const page = copies.find(isLoaded) ?? tab;
    const state = { ...JSON.parse(lazy.SessionStore.getTabState(tab)), ...page === tab ? {} : pageState(page) };
    for (const copy of copies) lazy.SessionStore.setCustomTabValue(copy, CLOSED_BY, mark);
    closingNow.add(mark);
    win.setTimeout(() => closingNow.delete(mark), 5000);
    saved.set(tab, { key, mark, copies, state, url: lazy.tabURL(page), label: tab.label, place: run.places.find(place => place.key === key) });
    cleanupClosures.set(tab, run.closures);
  }
  tabs = [...saved.keys()];
  if (!tabs.length) return 0;
  // Clear All closes without asking: Undo brings back what you typed.
  try { win.gBrowser.removeTabs(tabs, { animate: false, skipPermitUnload: force }); }
  finally { for (const tab of tabs) cleanupClosures.delete(tab); }
  let closed = 0;
  for (const tab of tabs) {
    // You can keep a page that asks before it closes.
    if (tab.isConnected && !tab.closing) {
      for (const copy of saved.get(tab).copies) lazy.SessionStore.deleteCustomTabValue(copy, CLOSED_BY);
      closingNow.delete(saved.get(tab).mark);
      continue;
    }
    const { copies, ...item } = saved.get(tab);
    const entry = run.closures.entries.get(tab) ?? null;
    if (entry && reason === "clear") {
      const trim = place => ({ ...place, before: place.before.slice(0, 8), after: place.after.slice(0, 8) });
      const place = trim(item.place);
      const group = run.groups.get(place.parent);
      const recovery = { key: item.key, position: run.closed.length, place, userContextId: item.state.userContextId ?? 0,
        group: group && !group.zen ? { ...group, place: trim(group.place) } : null };
      // Large sessions can still use Gecko's own closed-tab state.
      const snapshot = JSON.stringify(item.state);
      if (new TextEncoder().encode(snapshot).length <= 120_000) recovery.state = item.state;
      entry.recovery = recovery;
      entry.thumbnail = null;
    }
    run.closed.push({ ...item, entry });
    closed++;
  }
  return closed;
}

/** Brings a closed tab back with its history, name and login container. It
 * loads when you open it. Null if you've already reopened it. */
function reopenTab(win, item) {
  const open = Services.wm.getEnumerator("navigator:browser");
  for (const other of open) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win) !== lazy.PrivateBrowsingUtils.isWindowPrivate(other)) continue;
    for (const tab of other.gBrowser ? LimaZen.allTabs(other) : []) {
      if (!tab.closing && lazy.SessionStore.getCustomTabValue(tab, CLOSED_BY) === item.mark) return null;
    }
  }
  let state = item.state;
  if (!state?.entries?.length) {
    const closed = lazy.SessionStore.getClosedTabDataForWindow(win).find(entry => entry.state?.extData?.[CLOSED_BY] === item.mark);
    state = closed?.state ?? state;
  }
  const tab = win.gBrowser.addTab(item.url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}), createLazyBrowser: true,
    inBackground: true, skipAnimation: true, userContextId: state.userContextId ?? 0, lazyTabTitle: item.label });
  tab.limaId = item.key.slice("tab:".length);
  // What a pinned page goes back to when you reset it.
  if (state._zenPinnedInitialState) tab._zenPinnedInitialState = state._zenPinnedInitialState;
  if (state.entries?.length) lazy.SessionStore.setTabState(tab, { ...state, groupId: undefined, hidden: false });
  lazy.SessionStore.setCustomTabValue(tab, CLOSED_BY, item.mark);
  if (tab.label !== item.label) win.gBrowser._setTabLabel(tab, item.label, { _zenChangeLabelFlag: true });
  try {
    const closed = lazy.SessionStore.getClosedTabDataForWindow(win).find(entry => entry.state?.extData?.[CLOSED_BY] === item.mark);
    if (closed) lazy.SessionStore.forgetClosedTabById(closed.closedId);
  } catch {}
  return tab;
}

/** Not kept: below the Tabs header, outside Essentials, pinned tabs and
 * folders (a split view there counts too). Clear All closes these. */
function isTemporary(tab) {
  if (tab.pinned || tab.hasAttribute("zen-essential")) return false;
  for (let group = tab.group; group; group = group.group) if (group.isZenFolder) return false;
  return true;
}

export const LimaTabCleanup = {
  /** Review cleanup for the selected folder or the current window. */
  analyze(win, scope, { layout = false } = {}) {
    notPrivate(win);
    const { scopes, around } = scopesFor(win, scope);
    const chosen = scope === null ? null : around?.id ?? (scope ? null : scopes.at(-1).id);
    const { result } = analyzeScope(win, chosen);
    for (const change of result.suggestions.flatMap(suggestion => suggestion.changes)) change.key = changeKey(change);
    return { ...result, recent: this.recent(win), scope: chosen, scopes, scopeTitle: scopes.find(item => item.id === chosen)?.label ?? scopes[0].label,
      ...layout ? { layout: sidebarLayout(win, chosen ? win.document.getElementById(chosen) : null) } : {} };
  },

  /** The broom, in one click: closes exact duplicates and new tabs never
   * used, files tabs into folders whose rules you enabled, gathers two or
   * more related temporary tabs into named groups, and removes temporary
   * groups left empty. Tabs you arranged by hand, saved tabs and protected
   * tabs stay. Every change is checked again just before it's made, and the
   * whole run, in one motion, is one Undo. */
  async tidy(win, { groupOnly = false } = {}) {
    notPrivate(win);
    await refreshDownloads();
    const all = (state = false) => spaceTabs(win).map(tab => plainTab(win, tab, state));
    let planned = [];
    const counts = { filed: 0, sorted: 0, groups: 0, emptyGroups: 0, hits: new Set() };
    const done = await this.apply(win, () => (planned = groupOnly ? [] : automaticChanges(all(true))), {
      rows: [...spaceTabs(win).filter(tab => plainTab(win, tab).temporary), ...LimaZen.temporaryGroups(win)],
      then: () => this.gather(win, { groupOnly, counts, all }),
    });
    const run = cleanups.get(win).get(done.id);
    const closedKeys = new Set(run.closed.map(item => item.key));
    const closedAs = kind => planned.filter(change => change.kind === kind && closedKeys.has(`tab:${change.tabId}`)).length;
    // A folder that took a tab by its rule lights up as the tab lands.
    for (const folder of counts.hits) lazy.flashRuleFolder(win, folder);
    finishRun(win, run);
    run.done = { ...done, filed: done.filed + counts.filed, sorted: counts.sorted, duplicates: closedAs("duplicates"), blank: closedAs("blank"),
      emptyGroups: counts.emptyGroups };
    run.changed ||= counts.emptyGroups > 0;
    return { ...run.done, categories: counts.groups };
  },

  /** The broom's moves, made inside its run: tabs into folders by your
   * rules, related tabs into named groups, and empty groups removed. */
  gather(win, { groupOnly, counts, all }) {
    const byId = new Map(spaceTabs(win).map(tab => [tabId(tab), tab]));
    const automatic = () => LimaZen.temporaryGroups(win, "[lima-automatic-group]")
      .filter(group => group.isConnected && group.getAttribute("lima-automatic-group") === group.label);
    const rules = groupOnly ? [] : lazy.matchingRules(win);
    if (rules.length) {
      for (const candidate of all()) {
        if (!movable(candidate)) continue;
        const targets = rules.filter(({ rule }) => matchesFolderRule(candidate, rule));
        if (targets.length !== 1) continue;
        const tab = byId.get(candidate.id);
        const folder = targets[0].folder;
        putAt(win, tab, { ...placeOf(tab), parent: folder.id, pinned: true, before: [], after: [] });
        counts.hits.add(folder);
        counts.filed++;
      }
    }
    const existing = new Map(automatic().filter(group => contents(group).length).map(group => [group.label, group]));
    for (const [label, plain] of categorize(all(), new Set(existing.keys()))) {
      const list = plain.map(tab => byId.get(tab.id)).filter(tab => tab?.isConnected && !tab.closing);
      let group = existing.get(label);
      const joining = list.filter(tab => !group || tab.group !== group);
      if (!joining.length) continue;
      if (group) group.addTabs(joining);
      else {
        // In place of its first tab (or of the broom's group that tab is in).
        const first = list[0].group?.hasAttribute("lima-automatic-group") ? list[0].group : list[0];
        group = win.gBrowser.addTabGroup(list, { label, color: "gray", insertBefore: first });
        group?.setAttribute("lima-automatic-group", label);
        // Folded, so the sidebar reads as a few named groups. The one
        // holding the tab you're on stays open.
        if (group && !list.includes(win.gBrowser.selectedTab)) group.collapsed = true;
      }
      counts.sorted += joining.filter(tab => tab.group === group).length;
      if (group) counts.groups++;
    }
    // Temporary groups with nothing left in them (split views excepted).
    for (const group of groupOnly ? [] : LimaZen.temporaryGroups(win)) {
      if (!group.isConnected || contents(group).length) continue;
      group.remove();
      counts.emptyGroups++;
    }
    if (counts.emptyGroups) win.gBrowser.tabContainer._invalidateCachedTabs?.();
  },

  /** Archives the idle temporary tabs offered by the review. */
  archiveInactive(win) {
    const review = this.analyze(win, null);
    const keys = review.suggestions.find(item => item.id === "archive")?.changes.map(change => change.key) ?? [];
    return this.applySuggestions(win, null, keys);
  },

  /** Clear All: closes every temporary tab and group in this window, loaded,
   * playing, downloading or not. Only the tab you're looking at (with the
   * rest of its split view) and tabs in a live camera, microphone or
   * screen-sharing call stay. Essentials, pinned tabs and folders aren't
   * temporary. Undo reopens everything, in its groups. */
  async clear(win) {
    const current = win.gBrowser.selectedTab;
    const visible = new Set([current]);
    if (current?.group?.hasAttribute("split-view-group")) for (const tab of contents(current.group)) visible.add(tab);
    const inCall = tab => copiesOf(tab).some(copy => callProtection(copy) === "active");
    const candidates = () => spaceTabs(win).filter(isTemporary);
    const calls = candidates().filter(tab => !visible.has(tab) && inCall(tab));
    const done = await this.apply(win, () => candidates().map(tab => ({ tabId: tabId(tab), url: lazy.tabURL(tab) ?? "", action: "close" })),
      { closeReason: "clear", keep: tab => visible.has(tab) || inCall(tab) });
    // The calls that stayed, so the sidebar can mark each for a moment.
    const keptTabs = calls.filter(tab => tab.isConnected && !tab.closing);
    return { ...done, calls: keptTabs.length, kept: keptTabs.length, keptTabs };
  },

  /** Preview clearable web pages in a folder or throughout the window. */
  async clearable(win, folder, { pinned = false } = {}) {
    notPrivate(win);
    await refreshDownloads();
    const owned = folder ? folderTabs(win, folder) : spaceTabs(win).filter(tab => !tab.hasAttribute("zen-essential"));
    const tabs = owned.map(tab => plainTab(win, tab)).filter(tab => /^https?:/.test(tab.url));
    const reasons = tabs.map(tab => [tab, protection(pinned ? { ...tab, pinned: false } : tab)]);
    return { total: tabs.length, changes: reasons.filter(([, reason]) => !reason).map(([tab]) => ({ tabId: tab.id, title: tab.title, url: tab.url, folder: tab.folder, action: "close" })),
      protected: reasons.filter(([, reason]) => reason).map(([tab, reason]) => ({ id: tab.id, title: tab.title, reason })) };
  },

  /** Closes them, rechecking each one. The folder itself, notes, chats and
   * files stay. Undo reopens what closed. `only` limits it to tabs you saw. */
  async clearFolder(win, folder, { pinned = false, only = null } = {}) {
    notPrivate(win);
    if (folder !== null && !folder?.isConnected) throw new Error("That folder is gone.");
    const { total, changes } = await this.clearable(win, folder, { pinned });
    const done = await this.apply(win, only ? changes.filter(change => only.includes(change.tabId)) : changes, { pinned });
    return { ...done, kept: total - done.closed };
  },

  /** Applies the suggestions you chose, by key, and only ones Lima would
   * still make now. `skipped` counts the rest. */
  async applySuggestions(win, scope, keys) {
    notPrivate(win);
    await refreshDownloads();
    const chosen = new Set(keys);
    const suggested = () => analyzeScope(win, scope, true).result.suggestions.flatMap(suggestion => suggestion.changes).filter(change => chosen.has(changeKey(change)));
    const done = await this.apply(win, suggested);
    return { ...done, skipped: chosen.size - Object.keys(nothingDone()).reduce((sum, name) => sum + done[name], 0) };
  },

  /** Applies changes and returns an ID that undoes them. `changes` can be a
   * function, so it's worked out after any waiting, right before they're
   * made. `rows` are other rows the caller moves in the same run. */
  async apply(win, changes, { rows = [], pinned = false, closeReason = "cleanup", then = null, keep = null } = {}) {
    if (closeReason !== "clear") notPrivate(win);
    await refreshDownloads();
    const list = () => typeof changes === "function" ? changes() : changes;
    const proposed = list();
    const keys = new Set(proposed.map(changeKey));
    const open = new Map(spaceTabs(win).map(tab => [tabId(tab), tab]));
    await savePages(win, proposed.filter(change => ["close", "archive"].includes(change.action)).map(change => open.get(change.tabId)).filter(Boolean));
    // Nothing from here to the end of the changes waits, so what's checked
    // is what's changed.
    const byId = new Map(spaceTabs(win).map(tab => [tabId(tab), tab]));
    const doc = win.document;
    const acted = new Set();
    const ready = [];
    for (const change of list()) {
      if (!keys.has(changeKey(change))) continue;
      const tab = change.tabId ? byId.get(change.tabId) : null;
      const folder = change.folderId ? doc.getElementById(change.folderId) : null;
      const into = change.into ? doc.getElementById(change.into) : null;
      if (acted.has(tab ?? folder) || change.into && (!into?.isZenFolder || isKept(into))) continue;
      if (tab) {
        if (keep) { if (keep(tab)) continue; } else {
          const plain = plainTab(win, tab, change.action === "close" || change.action === "archive");
          if (protection(pinned ? { ...plain, pinned: false } : plain)) continue;
        }
      } else if (!folder?.isZenFolder || isKept(folder)) continue;
      acted.add(tab ?? folder);
      ready.push({ ...change, tab, folder, target: into });
    }
    const run = startRun([...rows, ...ready.flatMap(({ tab, folder }) => tab ? [tab] : [folder, ...contents(folder)])]);
    const done = nothingDone();
    const did = (action, count = 1) => { done[SUMMARY[action]] += count; };
    const attempt = (action, change) => {
      try { if (change() !== false) did(action); } catch (error) { Services.console.logStringMessage(`[lima] cleanup ${action}: ${error}`); }
    };
    const play = captureSidebar(win, { motion: closeReason === "clear" ? "sweep" : "gather" });
    const emptied = [];
    const grouped = new Map();
    for (const { action, tab, folder, target, destination } of ready) {
      if (action === "unload") attempt(action, () => win.gBrowser.discardBrowser(tab) ? void run.unloaded.push({ key: rowKey(tab), url: lazy.tabURL(tab) }) : false);
      else if (action === "rename" && destination) {
        attempt(action, () => {
          run.renamed.push({ key: rowKey(tab), label: tab.label, after: destination });
          tab.zenStaticLabel = destination;
          win.gBrowser._setTabLabel(tab, destination, { _zenChangeLabelFlag: true });
        });
      } else if (action === "file") attempt(action, () => putAt(win, tab, { ...placeOf(tab), parent: target.id, pinned: true, before: [], after: [] }));
      else if (action === "group" && destination) grouped.set(destination, [...grouped.get(destination) ?? [], tab]);
      else if (["removeFolder", "mergeFolder", "unwrapFolder", "flattenFolder"].includes(action)) {
        attempt(action, () => {
          if (action === "removeFolder" && contents(folder).length) return false;
          if (action === "unwrapFolder" && (contents(folder).length !== 1 || target.group !== folder)) return false;
          run.removed.push(describeGroup(folder));
          const holds = contents(folder);
          for (const item of holds) {
            putAt(win, item, action === "mergeFolder" ? { ...placeOf(item), parent: target.id, before: [], after: [] }
              : { ...placeOf(folder), before: [rowKey(folder)], after: [] });
          }
          emptied.push(folder);
          return true;
        });
      }
    }
    for (const [label, tabs] of grouped) {
      try {
        const folder = win.gZenFolders.createFolder(tabs, { label, collapsed: true });
        if (!folder) continue;
        run.created.push({ id: folder.id, label });
        did("group", tabs.filter(tab => tab.group === folder).length);
      } catch (error) { Services.console.logStringMessage(`[lima] cleanup folder: ${error}`); }
    }
    const tabsFor = action => ready.filter(change => change.action === action).map(change => change.tab);
    did("close", closeTabs(win, run, tabsFor("close"), closeReason, { force: closeReason === "clear" }));
    did("archive", closeTabs(win, run, tabsFor("archive"), "archive"));
    // The caller's own moves (the broom's groups), in the same motion and Undo.
    if (then) {
      try { then(run, done); } catch (error) { Services.console.logStringMessage(`[lima] cleanup: ${error}\n${error.stack}`); }
    }
    // Before waiting for the runtime, so rows never jump first.
    play();
    // Recorded before waiting, so Undo is there even if what's left fails.
    finishRun(win, run);
    for (const folder of emptied) await removeEmptyFolder(win, folder).catch(error => Services.console.logStringMessage(`[lima] cleanup folder: ${error}`));
    if (emptied.length) win.limaRelayoutFolders?.();
    if (run.closed.length) await flush();
    run.done = done;
    return { id: run.id, ...done };
  },

  /** Close Folder (or Archive): closes the folder's tabs, keeping any in
   * use, and removes the folder and the folders inside it once empty. Undo
   * brings back the folders and the tabs, in place. Archived tabs are in
   * History → Recently Closed and Archived. */
  async closeFolder(win, folder, { archive = false } = {}) {
    if (!folder?.isZenFolder || !folder.isConnected) throw new Error("That folder is gone.");
    if (isKept(folder)) throw new Error("A live folder keeps its own tabs.");
    if (archive) notPrivate(win);
    await refreshDownloads();
    const tabs = folderTabs(win, folder);
    const nested = [...folder.querySelectorAll("zen-folder")];
    await savePages(win, tabs);
    const closable = tabs.filter(tab => !protection({ ...plainTab(win, tab, true), pinned: false }));
    const run = startRun([folder, ...nested, ...tabs]);
    const play = captureSidebar(win, { motion: "sweep" });
    const closed = closeTabs(win, run, closable, archive ? "archive" : "folder");
    play();
    for (const item of [...nested.reverse(), folder]) {
      const saved = describeGroup(item);
      if (await removeEmptyFolder(win, item).catch(() => false)) run.removed.push(saved);
    }
    win.limaRelayoutFolders?.();
    finishRun(win, run);
    run.done = { ...nothingDone(), [archive ? "archived" : "closed"]: closed, removed: run.removed.length };
    if (run.closed.length) await flush();
    return { id: run.id, closed, kept: tabs.length - closed, removed: run.removed.length };
  },

  /** Make Temporary: the folder's tabs become a temporary group of the same
   * name below the Tabs header, and the folder goes. Undo makes it again. */
  async makeTemporary(win, folder) {
    if (!folder?.isZenFolder || !folder.isConnected) throw new Error("That folder is gone.");
    if (isKept(folder)) throw new Error("A live folder keeps its own tabs.");
    const tabs = folderTabs(win, folder).filter(tab => !tab.hasAttribute("zen-essential"));
    const nested = [...folder.querySelectorAll("zen-folder")];
    const run = startRun([folder, ...nested, ...tabs]);
    const play = captureSidebar(win, { motion: "gather" });
    const space = LimaZen.activeSpaceId(win);
    for (const tab of tabs) putAt(win, tab, { key: rowKey(tab), parent: null, space, pinned: false, before: [], after: [] });
    const label = String(folder.label ?? "");
    if (tabs.length) win.gBrowser.addTabGroup(tabs, { label, color: "gray", insertBefore: tabs[0] });
    for (const item of [...nested.reverse(), folder]) {
      const saved = describeGroup(item);
      if (await removeEmptyFolder(win, item).catch(() => false)) run.removed.push(saved);
    }
    play();
    win.limaRelayoutFolders?.();
    finishRun(win, run);
    run.done = { ...nothingDone(), grouped: tabs.length };
    return { id: run.id, moved: tabs.length };
  },

  /** Keep a temporary group as a folder of the same name. Undo undoes it. */
  keepGroup(win, group) {
    if (!group?.isConnected || group.isZenFolder || group.hasAttribute("split-view-group")) throw new Error("That group is gone.");
    const tabs = contents(group).filter(item => item.localName === "tab");
    const run = startRun([group, ...tabs]);
    const play = captureSidebar(win, { motion: "gather" });
    const folder = win.gZenFolders.createFolder(tabs, { label: String(group.label ?? ""), workspaceId: LimaZen.activeSpaceId(win) });
    if (folder) run.created.push({ id: folder.id, label: folder.label });
    play();
    finishRun(win, run);
    run.done = { ...nothingDone(), grouped: tabs.length };
    return { id: run.id, folder };
  },

  /** Moves folders or tabs somewhere else (`place` as in LimaSidebarPlaces),
   * as one Undo. Used by Move to Folder. */
  moveRows(win, rows, place) {
    const run = startRun(rows);
    const play = captureSidebar(win, { motion: "move" });
    for (const row of rows) putAt(win, row, { ...placeOf(row), ...place, before: [], after: [] });
    play();
    finishRun(win, run);
    run.done = { ...nothingDone(), filed: rows.length };
    return { id: run.id };
  },

  /** Merge Into and Flatten, as reviewed changes made now. */
  mergeFolder(win, folder, into) {
    return this.apply(win, [{ action: "mergeFolder", folderId: folder.id, into: into.id }]);
  },
  flattenFolder(win, folder) {
    return this.apply(win, [{ action: "flattenFolder", folderId: folder.id }]);
  },

  /** This window's runs that can still be undone, newest first. */
  recent(win) {
    return [...cleanups.get(win)?.values() ?? []].filter(run => run.changed).map(({ id, at, done }) => ({ id, at, done })).reverse();
  },

  /** A cleared batch can also be restored from History after a restart. */
  async restoreCleared(win, id) {
    notPrivate(win);
    const records = (await lazy.LimaBridge.request("browsing.list", { groupId: id, limit: 3000 }))
      .filter(entry => entry.reason === "clear" && !entry.restoredAt);
    const run = startRun([]);
    run.id = id;
    const stored = [];
    for (let i = 0; i < records.length; i += 10) {
      const batch = await Promise.all(records.slice(i, i + 10).map(async entry => ({
        entry, recovery: await lazy.LimaBridge.request("browsing.recovery", { id: entry.id }),
      })));
      stored.push(...batch);
    }
    stored.sort((a, b) => (a.recovery?.position ?? 0) - (b.recovery?.position ?? 0));
    const older = [];
    for (const { entry, recovery } of stored) {
      if (!recovery) { older.push(entry); continue; }
      const { key, place, group, state, userContextId } = recovery;
      const space = LimaZen.activeSpaceId(win);
      run.places.push({ ...place, space });
      if (group) {
        run.groups.set(group.id, { ...group, place: { ...group.place, space } });
        run.open.set(group.id, liveGroup(win, group.id)?.collapsed);
      }
      run.closed.push({ key, mark: `${id}:${key}`, state: state ?? { userContextId }, url: entry.url, label: entry.title, entry });
    }
    const done = await this.undoRun(win, run);
    if (older.length) done.restored += (await LimaBrowsingRewind.restoreEntries(win, older)).restored;
    return done;
  },

  /** Puts back what a run changed, except anything changed since (`kept`). */
  async undo(win, id) {
    const run = cleanups.get(win)?.get(id);
    if (!run) {
      notPrivate(win);
      const saved = (await lazy.LimaBridge.request("browsing.list", { groupId: id, limit: 3000 })).filter(entry => !entry.restoredAt);
      if (saved.some(entry => entry.reason === "clear")) return this.restoreCleared(win, id);
      return { ...await LimaBrowsingRewind.restoreEntries(win, saved), kept: 0 };
    }
    if (run.undoing) throw new Error("Lima is already undoing this.");
    run.undoing = true;
    try { return await this.undoRun(win, run); } finally { run.undoing = false; }
  },

  async undoRun(win, run) {
    const doc = win.document;
    const failures = [];
    let restored = 0, kept = 0;
    /** Does each item, and returns the ones that failed. */
    const each = (items, what, change) => items.filter(item => {
      try { change(item); return false; } catch (error) { failures.push(`${what}: ${error.message ?? error}`); return true; }
    });
    const play = captureSidebar(win, { motion: "return" });
    const current = win.gBrowser.selectedTab;
    let rows = rowsByKey(win);
    // Checked before anything moves: still where the run left it?
    const still = new Set([...run.moved].filter(([key, where]) => rows.has(key) && whereabouts(rows.get(key)) === where).map(([key]) => key));
    // A retry picks up the rows a failed Undo hadn't put back yet, including
    // tabs it had already reopened.
    for (const key of run.resume ?? []) if (rows.has(key)) still.add(key);
    run.resume = null;
    kept += [...run.moved.keys()].filter(key => !still.has(key)).length;
    for (const [key, before] of run.shifted) if (rows.has(key) && rowBefore(rows.get(key)) === before) still.add(key);
    const reclose = new Set([...run.open].filter(([group, open]) => open !== undefined && doc.getElementById(group)?.collapsed === open).map(([group]) => group));
    // Outer folders first, so inner ones have somewhere to go. One whose
    // contents you've since moved or closed doesn't come back empty.
    run.removed = each(run.removed.sort((a, b) => run.places.findIndex(place => place.key === `group:${a.id}`) - run.places.findIndex(place => place.key === `group:${b.id}`)),
      "Bring back a folder", saved => {
        const held = run.places.filter(place => place.parent === saved.id);
        if (doc.getElementById(saved.id)) return;
        if (held.length && !held.some(place => still.has(place.key) || run.closed.some(item => item.key === place.key))) { kept++; return; }
        remakeFolder(win, saved);
        still.add(`group:${saved.id}`);
      });
    const entries = [];
    run.closed = each(run.closed, "Reopen a tab", item => {
      const tab = reopenTab(win, item);
      if (item.entry) entries.push(item.entry.id);
      if (!tab) { kept++; return; }
      still.add(item.key);
      restored++;
    });
    rows = rowsByKey(win);
    // From right to left, so a row already put back can be the next one's
    // neighbour. After one fails, the rest wait for the retry: placed now,
    // they'd line up beside a row that isn't back yet.
    let stuck = false;
    const inOrder = (items, what, change) => items.filter(item => {
      if (stuck) return true;
      const left = each([item], what, change).length > 0;
      stuck ||= left;
      return left;
    });
    run.places = inOrder(run.places.slice().reverse(), "Move something back", place => {
      const node = rows.get(place.key);
      if (!node || !still.has(place.key)) return;
      // A temporary group goes when its last tab does, so make it again.
      const group = !liveGroup(win, place.parent) && run.open.get(place.parent) === undefined ? run.groups.get(place.parent) : null;
      if (group && !group.zen && node.localName === "tab") {
        doc.getElementById(group.id)?.remove();
        putAt(win, node, { ...group.place, pinned: false });
        win.gBrowser.addTabGroup([node], { id: group.id, label: group.label, color: group.color, insertBefore: node });
        reclose.add(group.id);
      } else putAt(win, node, place);
    }).reverse();
    run.renamed = each(run.renamed, "Rename a tab", ({ key, label, after }) => {
      const tab = rows.get(key);
      if (!tab || tab.zenStaticLabel !== after) { kept++; return; }
      delete tab.zenStaticLabel;
      win.gBrowser._setTabLabel(tab, label, { _zenChangeLabelFlag: true });
    });
    for (const groupId of reclose) {
      const group = doc.getElementById(groupId);
      if (group && group.collapsed !== run.groups.get(groupId).collapsed) group.collapsed = run.groups.get(groupId).collapsed;
    }
    if (current?.isConnected && !current.closing && win.gBrowser.selectedTab !== current) win.gBrowser.selectedTab = current;
    play();
    run.unloaded = each(run.unloaded, "Load a tab again", ({ key, url }) => {
      const tab = rows.get(key);
      if (tab && lazy.tabURL(tab) === url && (!tab.linkedPanel || tab.hasAttribute("pending"))) tab.linkedBrowser.reload();
    });
    // Folders the run made go if they're empty and you haven't renamed them.
    for (const made of run.created) {
      const folder = doc.getElementById(made.id);
      if (folder && String(folder.label) === made.label) await removeEmptyFolder(win, folder).catch(error => failures.push(`Remove a folder: ${error.message ?? error}`));
    }
    win.limaRelayoutFolders?.();
    // Only now can Rewind have all of what closed.
    if (entries.length) {
      await flush();
      await lazy.LimaBridge.request("browsing.markRestored", { ids: entries }).catch(() => {});
    }
    if (failures.length) {
      run.resume = new Set(run.places.map(place => place.key).filter(key => still.has(key)));
      finishRun(win, run);
      throw new Error(failures.join(". "));
    }
    cleanups.get(win)?.delete(run.id);
    return { restored, kept };
  },
};
