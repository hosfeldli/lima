import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { copyInFolder, matchesFolderRule, pickRule } from "resource://lima-ui/folder-rules.sys.mjs";
/* Browsing Rewind: one timeline of History, Recently Closed, Recently
 * Cleared and Archived tabs, with a small picture of each page so you can
 * recognise what you had open. Pages you close are remembered with the
 * space and folder they were in, so they come back where they were (with
 * their back/forward history when Firefox still has the closed tab). Built
 * from the browser's own tab events and History; private windows are never
 * recorded. Smart Tab Cleanup records what it closes here too, so a cleanup
 * can be undone. */

import { analyze, automaticChanges, changeFromKey, changeKey, isBlankTab, pageKey, protection, workInProgress, workReason } from "resource://lima/ui/tab-cleanup.sys.mjs";
import { canonicalFor } from "resource://lima/ui/page-identity.sys.mjs";
import { TEMPORARY_ATTR } from "resource://lima-ui/containers.sys.mjs";
import { categorize, movable } from "resource://lima/ui/tab-categories.sys.mjs";
import { learnedFilings } from "resource://lima/ui/learning.sys.mjs";
import { similarityFrom, similarityText } from "resource://lima/ui/tab-semantic.sys.mjs";
import { sensitiveURL } from "resource://lima/ui/rewind-privacy.sys.mjs";
import { captureSidebar } from "resource://lima/LimaSidebarMotion.sys.mjs";
import { callProtection } from "resource://lima/LimaCallProtection.sys.mjs";
import { keepInPlace } from "resource://lima/LimaSidebarLayout.sys.mjs";
import { contents, describeGroup, parentOf, placeOf, putAt, remakeFolder, removeEmptyFolder, rowKey, rowsByKey, tabId, whereabouts } from "resource://lima/LimaSidebarPlaces.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  LimaForgetOnClose: "resource://lima/LimaForgetOnClose.sys.mjs",
  LimaMini: "resource://lima/LimaMini.sys.mjs",
  flashRuleFolder: "resource://lima/LimaFolderRules.sys.mjs",
  LimaSignal: "resource://lima/LimaSignal.sys.mjs",
  LimaPower: "resource://lima/LimaPower.sys.mjs",
  haptic: "resource://lima/LimaHaptics.sys.mjs",
  matchingRules: "resource://lima/LimaFolderRules.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  LimaOps: "resource://lima/LimaOps.sys.mjs",
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  SessionSaver: "moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs",
  preserveFolderDisclosure: "resource://lima/LimaFolderDisclosure.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  tabTitle: "resource://lima/LimaTabs.sys.mjs",
});

const uuid = () => Services.uuid.generateUUID().toString().slice(1, -1);
const pending = [];
/** Pictures for entries waiting to be written, by entry ID: a data URL, or
 * a capture still under way. Kept apart from the entry, which a cleanup
 * may trim before it's written. */
const pendingPictures = new Map();
let flushTimer = null;
let writing = Promise.resolve();
function flush() {
  flushTimer = null;
  if (!pending.length) return writing;
  const entries = pending.splice(0);
  async function write() {
    // A capture that started as the tab closed gets a moment to finish.
    const pictures = await Promise.all(entries.map(entry => Promise.race([pendingPictures.get(entry.id), new Promise(resolve => lazy.setTimeout(resolve, 300))])
      .catch(() => null)));
    const ready = entries.map((entry, index) => {
      pendingPictures.delete(entry.id);
      return { ...entry, thumbnail: thumbnailAllowed(entry.url) ? pictures[index] ?? null : null };
    });
    // Bound the frame even if every page has a recovery snapshot.
    for (let start = 0; start < ready.length; start += 12) {
      await lazy.LimaBridge.request("browsing.record", { entries: ready.slice(start, start + 12) });
    }
  }
  const result = writing.then(write);
  writing = result.catch(error => Services.console.logStringMessage(`[lima] browsing record: ${error}`));
  return writing;
}

/** Writes the session file now instead of within 15 seconds. */
function persistSession() {
  Promise.resolve().then(() => lazy.SessionSaver.run()).catch(error => Services.console.logStringMessage(`[lima] session save: ${error}`));
}

function spaceOf(win, tab) {
  const id = tab.getAttribute("zen-workspace-id") || null;
  let name = null;
  name = LimaZen.spaceName(win, id);
  return { id, name };
}

/** A container id that still has its identity, or 0. */
function liveContainer(id) {
  const number = Number(id) || 0;
  if (!number) return 0;
  try { return lazy.ContextualIdentityService.getPublicIdentityFromId(number) ? number : 0; } catch { return 0; }
}

function entryFor(win, tab, reason, groupId = null) {
  const url = lazy.tabURL(tab) ?? "";
  if (!/^https?:/.test(url)) return null;
  const space = spaceOf(win, tab);
  const folder = tab.group?.isZenFolder ? tab.group : null;
  const image = typeof tab.image === "string" && tab.image.startsWith("data:image/") && tab.image.length < 8000 ? tab.image : null;
  return { id: uuid(), url, title: tab.label || url, icon: image, at: Date.now(), space: space.id, spaceName: space.name,
    folder: folder?.label ?? null, folderId: folder?.id ?? null,
    // Its container, so it comes back in it (LimaContainers).
    ...Number(tab.getAttribute("usercontextid")) > 0 ? { userContextId: Number(tab.getAttribute("usercontextid")) } : {},
    reason, groupId };
}

export function record(win, tab, reason, groupId = null) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
  const entry = entryFor(win, tab, reason, groupId);
  if (!entry) return;
  // A site you chose to forget on close leaves nothing behind (LimaForgetOnClose).
  if (lazy.LimaForgetOnClose.forgets(entry.url)) return;
  // The picture as you left the page; a fresh one if that's out of date.
  // Never waited for here: closing the tab goes on at once.
  if (thumbnailAllowed(entry.url)) {
    const cached = tab.limaThumbnail?.url === entry.url ? tab.limaThumbnail : null;
    pendingPictures.set(entry.id, cached && Date.now() - cached.at < STALE_MS ? Promise.resolve(cached.data)
      : captureThumbnail(win, tab, { closing: true }).then(data => data ?? cached?.data ?? null, () => cached?.data ?? null));
  }
  pending.push(entry);
  flushTimer ??= win.setTimeout(flush, 400);
  return entry;
}

/* Thumbnails: a 320×200 picture of a page once it has been on screen for a
 * few seconds, as you leave it, and as it closes. Gecko draws it from what
 * is already painted (no extra load). Never for private windows, about:
 * pages, sign-in, checkout, bank, mail or health pages, or sites you
 * exclude. Kept on this Mac, sealed, within the size you chose in Settings
 * → Privacy & Security → Advanced, and deleted with History. */
// Which pages are sensitive: ui/rewind-privacy.sys.mjs.
const DWELL_MS = 3000;
/** A picture older than this is taken again when you leave or close the page. */
const STALE_MS = 60_000;
/** A History page's picture is saved at most this often. */
const SAVE_EVERY_MS = 10 * 60_000;
const THUMB_WIDTH = 320, THUMB_HEIGHT = 200;
export const BUDGET_PREF = "lima.rewind.thumbnailBudgetMB";
export const thumbnailBudgetMB = () => Math.max(0, Services.prefs.getIntPref(BUDGET_PREF, 200));
/** Days Browsing Rewind keeps pages: 7, 30 (to start), 90 or 365. */
export const RETENTION_PREF = "lima.rewind.retentionDays";
export const RETENTION_CHOICES = [7, 30, 90, 365];
export const retentionDays = () => {
  const days = Services.prefs.getIntPref(RETENTION_PREF, 30);
  return RETENTION_CHOICES.includes(days) ? days : 30;
};
export const thumbnailsOn = () => Services.prefs.getBoolPref("lima.rewind.thumbnails", true) && thumbnailBudgetMB() > 0;
function excluded(url) {
  if (sensitiveURL(url)) return true;
  let host = "";
  try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { return true; }
  return Services.prefs.getStringPref("lima.rewind.thumbnailExclusions", "").split(",").map(item => item.trim().replace(/^www\./, "")).filter(Boolean)
    .some(item => host === item || host.endsWith(`.${item}`));
}
export const thumbnailAllowed = url => thumbnailsOn() && /^https?:/.test(url) && !excluded(url);
/** Whether `url` is a page no picture is kept of (sensitive, or a site you excluded), whatever Rewind's own switch says. */
export const pictureExcluded = url => excluded(url);

/** Draws the page as it is on screen into a small WebP (about 15–25 KB). */
async function snapshot(win, tab) {
  const browser = tab.linkedBrowser;
  const global = browser?.browsingContext?.currentWindowGlobal;
  const width = browser?.clientWidth || 1200, height = browser?.clientHeight || 800;
  if (!global || width < 50 || height < 50) return null;
  const source = Math.min(height, width * THUMB_HEIGHT / THUMB_WIDTH);
  const bitmap = await global.drawSnapshot(new win.DOMRect(0, 0, width, source), THUMB_WIDTH / width, "white");
  const canvas = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
  canvas.width = THUMB_WIDTH;
  canvas.height = THUMB_HEIGHT;
  const context = canvas.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, THUMB_WIDTH, THUMB_HEIGHT);
  context.drawImage(bitmap, 0, 0, THUMB_WIDTH, bitmap.height * THUMB_WIDTH / bitmap.width);
  bitmap.close?.();
  for (const quality of [0.72, 0.5]) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", quality));
    if (!blob) return null;
    if (blob.size > 60_000) continue;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${blob.type};base64,${win.btoa(binary)}`;
  }
  return null;
}

/** Takes a tab's picture and keeps it with the tab; `save` also keeps it
 * for the page's History visits. Resolves to the data URL, or null. */
async function captureThumbnail(win, tab, { save = false, closing = false } = {}) {
  try {
    if (!thumbnailsOn() || (!closing && tab.closing) || !tab.linkedPanel || tab.hasAttribute("pending")) return null;
    // On battery or in Low Power Mode, page pictures pause (LimaPower).
    if (lazy.LimaPower.saving()) return null;
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
    const url = lazy.tabURL(tab) ?? "";
    if (!thumbnailAllowed(url)) { tab.limaThumbnail = null; return null; }
    const data = await snapshot(win, tab);
    if (!data || !thumbnailAllowed(url) || (!closing && lazy.tabURL(tab) !== url)) return null;
    const at = Date.now();
    tab.limaThumbnail = { url, data, at };
    // Also kept for this tab's Rewind timeline (its last 40 pages).
    tab.limaPages ??= new Map();
    const page = tab.limaPages.get(url) ?? { at };
    tab.limaPages.delete(url);
    tab.limaPages.set(url, { ...page, data });
    while (tab.limaPages.size > 40) tab.limaPages.delete(tab.limaPages.keys().next().value);
    tab.limaSaved ??= new Map();
    if (save && !(at - (tab.limaSaved.get(url) ?? 0) < SAVE_EVERY_MS)) {
      tab.limaSaved.set(url, at);
      lazy.LimaBridge.request("browsing.thumbnails.put", { url, data, at })
        .catch(error => Services.console.logStringMessage(`[lima] rewind thumbnail: ${error}`));
    }
    return data;
  } catch {
    return null;
  }
}

/** A picture once the page you're on has been on screen for a few seconds. */
function scheduleDwell(win) {
  win.clearTimeout(win.limaRewindDwell);
  const tab = win.gBrowser.selectedTab;
  const url = tab && lazy.tabURL(tab);
  if (!url || !/^https?:/.test(url)) return;
  win.limaRewindDwell = win.setTimeout(() => {
    if (win.closed || win.gBrowser.selectedTab !== tab || lazy.tabURL(tab) !== url || tab.hasAttribute("busy")) return;
    if (win.windowState === win.STATE_MINIMIZED || win.document.hidden) return;
    const cached = tab.limaThumbnail;
    if (cached?.url === url && Date.now() - cached.at < STALE_MS) return;
    captureThumbnail(win, tab, { save: true });
  }, DWELL_MS);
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

/* Clear History clears Rewind too: its records and pictures for the same
 * time range or site, and the pictures each open tab keeps in memory. */
let watchingHistory = false;
function forgetInMemory(matches = () => true) {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    for (const tab of win.gBrowser?.tabs ?? []) {
      if (tab.limaThumbnail && matches(tab.limaThumbnail.url, tab.limaThumbnail.at)) tab.limaThumbnail = null;
      for (const [url, page] of tab.limaPages ?? []) if (matches(url, page.at)) tab.limaPages.delete(url);
      tab.limaSaved?.clear();
    }
  }
}
const sameSite = (url, host) => { try { const page = new URL(url).hostname; return page === host || page.endsWith(`.${host}`); } catch { return false; } };
function watchHistory() {
  if (watchingHistory) return;
  watchingHistory = true;
  const clear = params => lazy.LimaBridge.request("browsing.clearHistory", params)
    .catch(error => Services.console.logStringMessage(`[lima] rewind clear history: ${error}`));
  Services.obs.addObserver((subject, topic, data) => {
    // Firefox passes the start of the range in microseconds, or nothing for all of it.
    const since = data ? Number(data) / 1000 : null;
    pending.length = 0;
    pendingPictures.clear();
    forgetInMemory((url, at) => since == null || !Number.isFinite(since) || (at ?? Date.now()) >= since);
    clear(since != null && Number.isFinite(since) ? { since } : {});
  }, "browser:purge-session-history");
  Services.obs.addObserver((subject, topic, host) => {
    if (!host) return;
    forgetInMemory(url => sameSite(url, host));
    clear({ host });
  }, "browser:purge-session-history-for-domain");
  // The runtime keeps the pictures within the size chosen in Settings (none when off).
  const syncBudget = () => lazy.LimaBridge.request("browsing.thumbnails.configure",
    { budget: (Services.prefs.getBoolPref("lima.rewind.thumbnails", true) ? thumbnailBudgetMB() : 0) * 1024 * 1024 }).catch(() => {});
  for (const pref of ["lima.rewind.thumbnails", BUDGET_PREF]) Services.prefs.addObserver(pref, syncBudget);
  syncBudget();
  // How long the timeline keeps pages (Settings → Privacy & Security → Advanced).
  const syncRetention = () => lazy.LimaBridge.request("browsing.configure", { retentionDays: retentionDays() }).catch(() => {});
  Services.prefs.addObserver(RETENTION_PREF, syncRetention);
  syncRetention();
  let removed = [];
  PlacesObservers.addListener(["page-removed", "history-cleared"], events => {
    for (const event of events) {
      if (event.type === "history-cleared") { removed = []; forgetInMemory(); clear({}); return; }
      if (event.isRemovedFromStore && /^https?:/.test(event.url)) removed.push(event.url);
    }
    if (!removed.length) return;
    const urls = removed.splice(0);
    const gone = new Set(urls);
    forgetInMemory(url => gone.has(url));
    lazy.LimaBridge.request("browsing.forgetPages", { urls }).catch(() => {});
  });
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

/** Tab History, the pop-up: this tab's pages on a scrollable timeline.
 * "Rewind" is only Browsing Rewind, the timeline of every tab. */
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
    panel.setAttribute("aria-label", "Tab History");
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
      h(doc, "div", {}, h(doc, "strong", { text: "Tab History" }),
        h(doc, "span", { class: "rw-sub", text: stops.length > 1 ? `${back ? `${back} page${back === 1 ? "" : "s"} back` : "You're at the start"} · ${stops.length} in this tab` : "Nothing in this tab's history yet" })),
      h(doc, "button", { class: "rw-link", onclick: () => {
        close();
        import("resource://lima/LimaTabs.sys.mjs").then(({ LimaTabs }) => LimaTabs.openOrFocus(win, "about:lima?view=rewind"));
      } }, "Browsing Rewind →")),
    stops.length ? strip : null);
  panel.replaceChildren(body);
  panel.addEventListener("popupshown", () => {
    const current = strip.querySelector('[data-current]');
    current?.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
    (current ?? strip.querySelector(".rw-stop"))?.focus();
  }, { once: true });
  panel.openPopup(anchor, "bottomleft topleft", 0, 0, false);
}

/** The Tab History button, always just left of Back. */
function addToolbarButton(win) {
  const doc = win.document;
  if (!doc.getElementById("back-button") || doc.getElementById("lima-rewind-button")) return;
  const button = doc.createXULElement("toolbarbutton");
  button.id = "lima-rewind-button";
  button.className = "toolbarbutton-1 chromeclass-toolbar-additional";
  button.setAttribute("label", "Tab History");
  button.setAttribute("tooltiptext", "Tab History: every page this tab visited");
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

/* The timeline page's data: History visits from Places with Rewind's own
 * records, newest first, in one list. */
const KINDS = { clear: "cleared", archive: "archived", saved: "saved" };
// One text column per visit: reading one value per row instead of five
// halves the time to read 10,000 visits.
const HISTORY_SQL = `SELECT v.id || char(31) || v.visit_date || char(31) || h.url || char(31) ||
    replace(IFNULL(h.title, ''), char(31), ' ') || char(31) || replace(IFNULL(substr(h.description, 1, 240), ''), char(31), ' ')
  FROM moz_historyvisits v JOIN moz_places h ON h.id = v.place_id
  WHERE h.hidden = 0 AND v.visit_type NOT IN (4, 7, 8, 9)
    AND (h.url_hash BETWEEN hash('https', 'prefix_lo') AND hash('https', 'prefix_hi')
      OR h.url_hash BETWEEN hash('http', 'prefix_lo') AND hash('http', 'prefix_hi'))
    __FILTER__
  ORDER BY v.visit_date DESC LIMIT :limit`;

async function historyVisits({ limit, query }) {
  const db = await lazy.PlacesUtils.promiseDBConnection();
  const terms = String(query ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const params = { limit };
  const filter = terms.map((term, index) => {
    params[`t${index}`] = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
    return `AND (h.title LIKE :t${index} ESCAPE '\\' OR h.url LIKE :t${index} ESCAPE '\\' OR h.description LIKE :t${index} ESCAPE '\\')`;
  }).join(" ");
  const visits = [];
  await db.executeCached(HISTORY_SQL.replace("__FILTER__", filter), params, row => {
    const [id, date, url, title, text] = row.getResultByIndex(0).split("\x1f");
    const visit = { k: `h${id}`, kind: "history", url, title: title || url, at: Math.round(Number(date) / 1000) };
    if (text) visit.text = text;
    visits.push(visit);
  });
  return visits;
}

async function rewindRecords(limit) {
  const all = [];
  let before;
  while (all.length < limit) {
    const page = await lazy.LimaBridge.request("browsing.timeline", { limit: Math.min(4000, limit - all.length), ...before ? { before } : {} });
    for (const [id, url, title, at, reason, group, folder, folderId, space, restored, name] of page?.rows ?? []) {
      all.push({ k: `r${id}`, id, kind: KINDS[reason] ?? "closed", reason, url, title: title || url, at,
        ...group ? { group } : {}, ...folder ? { folder } : {}, ...folderId ? { folderId } : {}, ...space ? { space } : {}, ...restored ? { restored } : {},
        ...name ? { name } : {} });
    }
    if (!page?.more || !page.rows?.length) break;
    before = page.rows.at(-1)[3];
  }
  return all;
}

/** Favicons Places saved, by site, for the cards on screen. */
const icons = new Map();
async function placesIcon(url) {
  let origin;
  try { origin = new URL(url).origin; } catch { return null; }
  if (icons.has(origin)) return icons.get(origin);
  let found = null;
  for (const candidate of [url, `${origin}/`]) {
    try {
      const icon = await lazy.PlacesUtils.favicons.getFaviconForPage?.(Services.io.newURI(candidate), 32);
      if (icon?.dataURI?.spec) { found = icon.dataURI.spec; break; }
    } catch {}
  }
  icons.set(origin, found);
  if (icons.size > 2000) icons.delete(icons.keys().next().value);
  return found;
}

export const LimaBrowsingRewind = {
  /** Tab History for the tab you're on, under its button (⌘K → Tab History). */
  openTabHistory(win) {
    const anchor = win.document.getElementById("lima-rewind-button") ?? win.document.getElementById("back-button");
    return openRewindPanel(win, anchor);
  },

  install(win) {
    if (win.limaRewind) return;
    win.limaRewind = true;
    // Private windows get the tab timeline (no pictures or times); nothing is recorded.
    if (!win.document.documentElement.hasAttribute("lima-mini")) addToolbarButton(win);
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    watchHistory();
    const mini = win.document.documentElement.hasAttribute("lima-mini");
    win.gBrowser.tabContainer.addEventListener("TabClose", event => {
      const tab = event.target;
      // A snoozed tab comes back by itself (LimaSnooze); an undone copy was never yours.
      if (tab.hasAttribute("zen-empty-tab") || tab.hasAttribute("lima-snoozing") || tab.hasAttribute("lima-unrecorded")) return;
      // Moved to another window (Mini Lima's Open in Lima), not closed.
      if (mini && event.detail?.adoptedBy) return;
      // A folder closing takes its tabs with it: they come back together.
      const folder = tab.group?.isZenFolder ? tab.group : null;
      const closingFolder = folder && (folder.removing || !folder.isConnected || folder.hasAttribute("closing"));
      const cleanup = cleanupClosures.get(tab);
      // The same tab closing in Zen's other windows was already recorded.
      if (!cleanup && closingNow.has(lazy.SessionStore.getCustomTabValue(tab, CLOSED_BY))) return;
      const reason = cleanup ? cleanup.reason : mini ? "dismissed" : closingFolder ? "folder" : "closed";
      const group = cleanup?.id ?? (closingFolder ? `${folder.id}:${Math.floor(Date.now() / 5000)}` : null);
      const entry = record(win, tab, reason, group);
      if (entry && cleanup) cleanup.entries.set(tab, entry);
      // A page from another app: Rewind's From other apps lists it by app.
      if (entry && mini) entry.name = lazy.LimaMini.sourceFor(win) ?? entry.name;
    });
    // When you arrived on each page, for the tab's timeline.
    win.gBrowser.addTabsProgressListener({
      onLocationChange(browser, progress, request, location) {
        if (!progress?.isTopLevel) return;
        const tab = win.gBrowser.getTabForBrowser(browser);
        if (tab && location?.spec) noteVisit(tab, location.spec);
        if (tab?.selected) scheduleDwell(win);
      },
    });
    // Pictures as you leave a tab, and once the tab you're on has been on screen a few seconds.
    win.gBrowser.tabContainer.addEventListener("TabSelect", event => {
      const previous = event.detail?.previousTab;
      const cached = previous?.limaThumbnail;
      if (previous && !(cached?.url === lazy.tabURL(previous) && Date.now() - cached.at < STALE_MS)) captureThumbnail(win, previous, { save: true });
      scheduleDwell(win);
    });
    win.gBrowser.tabContainer.addEventListener("TabAttrModified", event => {
      const tab = event.target;
      if (tab.selected && event.detail?.changed?.includes("busy") && !tab.hasAttribute("busy")) scheduleDwell(win);
    });
    // Dismissing Mini Lima closes its window, not its tabs one by one.
    if (mini) win.addEventListener("unload", () => {
      const app = lazy.LimaMini.sourceFor(win);
      for (const tab of win.gBrowser.tabs) {
        // Saved (Read Later, a folder) or moved: not dismissed.
        if (tab.hasAttribute("lima-unrecorded")) continue;
        const entry = record(win, tab, "dismissed");
        if (entry && app) entry.name = app;
      }
      flush();
    }, { once: true });
  },

  /** The timeline: History visits and Rewind's records, newest first.
   * `query` also searches History beyond the newest visits. */
  async timeline(win, { limit = 10_000, query = "" } = {}) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Browsing Rewind works in your normal windows.");
    limit = Math.max(1, Math.min(10_000, Number(limit) || 10_000));
    await flush();
    const [history, records] = await Promise.all([
      historyVisits({ limit, query }).catch(error => { Services.console.logStringMessage(`[lima] rewind history: ${error}`); return []; }),
      query ? Promise.resolve([]) : rewindRecords(limit),
    ]);
    return { entries: [...records, ...history].sort((a, b) => b.at - a.at), complete: history.length < limit };
  },

  /** Pictures and icons for the cards on screen: [{key, id?, url}]. */
  async media(items) {
    const list = items.filter(item => typeof item?.key === "string" && typeof item.url === "string").slice(0, 120)
      .map(({ key, id, url }) => ({ key, url, ...typeof id === "string" ? { id } : {} }));
    const found = list.length ? await lazy.LimaBridge.request("browsing.media", { items: list }).catch(() => ({})) : {};
    await Promise.all(list.map(async item => {
      const media = found[item.key] ??= {};
      if (!thumbnailAllowed(item.url)) delete media.thumbnail;
      media.icon ??= await placesIcon(item.url);
    }));
    return found;
  },

  /** Restore from the timeline: closed pages by ID, cleared batches as they
   * were (groups, order, containers), and History pages by address, as one
   * return into the sidebar. Folders that are gone come back by name. */
  async restoreTimeline(win, { ids = [], batches = [], urls = [], folder = "" } = {}) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Restore pages in a normal window.");
    // Into a folder you named: every page that comes back goes into a new
    // folder of that name, in the order they come back.
    const name = String(folder ?? "").trim().slice(0, 120);
    if (name) {
      const before = new Set(win.gBrowser.tabs);
      const current = win.gBrowser.selectedTab;
      const done = await this.restoreTimeline(win, { ids, batches, urls });
      const tabs = [...win.gBrowser.tabs].filter(tab => !before.has(tab) && !tab.closing && !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab"));
      let made = null;
      if (tabs.length) {
        const play = captureSidebar(win, { motion: "gather" });
        try {
          made = win.gZenFolders.createFolder(tabs, { label: name, workspaceId: LimaZen.activeSpaceId(win) });
        } finally { play(); }
      }
      // Restoring into a folder leaves you where you were.
      if (current?.isConnected && !current.closing) win.gBrowser.selectedTab = current;
      return { ...done, folder: made?.label ?? null, folderId: made?.id ?? null };
    }
    let restored = 0;
    for (const batch of batches) restored += (await LimaTabCleanup.restoreCleared(win, batch)).restored ?? 0;
    const entries = ids.length ? (await lazy.LimaBridge.request("browsing.list", { ids, limit: ids.length })) : [];
    const play = captureSidebar(win, { motion: "return" });
    try {
      if (entries.length) restored += (await this.restoreEntries(win, entries, { remakeFolders: true })).restored;
      let first = null;
      for (const url of urls) {
        if (!/^https?:/.test(url)) continue;
        const tab = win.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}), inBackground: true, skipAnimation: true });
        LimaZen.moveTabToSpace(win, tab, LimaZen.activeSpaceId(win));
        first ??= tab;
        restored++;
      }
      if (first && !entries.length && !batches.length) win.gBrowser.selectedTab = first;
    } finally {
      play();
    }
    return { restored };
  },

  /** Keeps these pages ({ url, title, at, folder?, id? }) as a session named
   * `name`, beyond the timeline's retention, until you forget it. */
  async saveSession(win, { name, pages }) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Private windows don't save sessions.");
    const list = (Array.isArray(pages) ? pages : []).filter(page => /^https?:\/\//.test(page?.url ?? "")).slice(0, 500)
      .map(page => ({ url: String(page.url), title: String(page.title ?? page.url).slice(0, 300), at: Number(page.at) || Date.now(),
        ...page.folder ? { folder: String(page.folder).slice(0, 120) } : {}, ...typeof page.id === "string" ? { from: page.id } : {} }));
    if (!list.length) throw new Error("Choose pages to save.");
    return lazy.LimaBridge.request("browsing.saveSession", { name: String(name ?? "").slice(0, 120), pages: list });
  },

  /** Forgets a saved session and its pictures. */
  forgetSession(win, groupId) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Private windows have no saved sessions.");
    return lazy.LimaBridge.request("browsing.forgetSession", { groupId: String(groupId) });
  },

  /** Reopens entries in the current window, keeping the original folder and
   * the closed tab's history when Firefox still has it. */
  async restore(win, ids) {
    const all = await lazy.LimaBridge.request("browsing.list", { ids, limit: Math.max(1, ids.length) });
    return this.restoreEntries(win, all.filter(entry => ids.includes(entry.id)));
  },

  async restoreEntries(win, entries, { remakeFolders = false } = {}) {
    const closed = (() => { try { return lazy.SessionStore.getClosedTabDataForWindow(win); } catch { return []; } })();
    let opened = null;
    const homeless = new Map();
    for (const entry of entries.toReversed()) {
      let tab = null;
      const index = closed.findIndex(item => item.state?.entries?.at?.(item.state.index - 1)?.url === entry.url || item.state?.entries?.some?.(step => step.url === entry.url));
      if (index >= 0) {
        try { tab = lazy.SessionStore.undoCloseTab(win, index); closed.splice(index, 1); } catch { tab = null; }
      }
      const folder = entry.folderId && win.document.getElementById(entry.folderId);
      // A page comes back in the container it was in (if that container is
      // still there), or in its folder's container.
      tab ??= win.gBrowser.addTab(entry.url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}), inBackground: true,
        userContextId: liveContainer(entry.userContextId) || (folder?.isZenFolder ? Number(folder.closest("zen-folder[lima-container]")?.getAttribute("lima-container")) || 0 : 0) });
      LimaZen.moveTabToSpace(win, tab, LimaZen.activeSpaceId(win));
      if (folder?.isZenFolder) { try { lazy.preserveFolderDisclosure(folder, () => folder.addTabs([tab])); } catch {} }
      else if (remakeFolders && entry.folder) homeless.set(entry.folder, [...homeless.get(entry.folder) ?? [], tab]);
      opened ??= tab;
    }
    // A whole session's folder that has since gone comes back with its name.
    for (const [label, tabs] of homeless) {
      try { win.gZenFolders?.createFolder(tabs.toReversed(), { label, workspaceId: LimaZen.activeSpaceId(win) }); } catch (error) {
        Services.console.logStringMessage(`[lima] rewind folder: ${error}`);
      }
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

/** A page's own address and fingerprint, as last read for this address. */
function identityOf(tab, url) {
  const known = tab.limaIdentity;
  if (!known || known.url !== url) return {};
  return { canonical: canonicalFor(url, known) ?? undefined, fingerprint: known.fingerprint || undefined, textLength: known.textLength || 0 };
}

/** Reads each loaded web tab's canonical address and fingerprint (LimaPage),
 * at most `timeout` ms in all, for content-aware duplicates. Tabs already
 * read at their current address aren't asked again. */
export async function readIdentities(win, { timeout = 400 } = {}) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return 0;
  const asks = [];
  for (const tab of spaceTabs(win)) {
    const browser = tab.linkedBrowser;
    const url = browser?.currentURI?.spec ?? "";
    if (!isLoaded(tab) || !/^https?:/.test(url) || tab.limaIdentity?.url === url) continue;
    // A tab still loading can show its new address over the old blank
    // document, where getActor throws; it's read next time.
    let actor = null;
    try { actor = browser.browsingContext?.currentWindowGlobal?.getActor?.("LimaPage"); } catch {}
    if (!actor) continue;
    asks.push(actor.sendQuery("page:identity").then(identity => {
      if (identity?.url === url) tab.limaIdentity = identity;
    }).catch(() => {}));
  }
  await Promise.race([Promise.all(asks), new Promise(resolve => lazy.setTimeout(resolve, timeout))]);
  return asks.length;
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
    id: tabId(tab), url, title: tab.label || url, lastAccessed: Math.max(...copies.map(copy => copy.lastAccessed || 0)),
    // (A container's temporary tabs are pinned only so its folder can hold them.)
    pinned: tab.pinned && !folder && !(isContainerTemporary(tab) && !tab.group?.hasAttribute("split-view-group")), essential: tab.hasAttribute("zen-essential"),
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
    // group there (the broom's, or yours) is still temporary, and so is a
    // container's temporary tab (opened from it, at the end of its folder).
    temporary: isContainerTemporary(tab) ? !tab.splitView : !tab.pinned && !tab.hasAttribute("zen-essential") && !tab.splitView &&
      (!tab.group || (!tab.group.isZenFolder && !tab.group.hasAttribute("split-view-group"))),
    containerTemp: isContainerTemporary(tab),
    // In a group; a container's temporary tab straight in its folder is loose.
    grouped: !!tab.group && !(tab.group.isZenFolder && isContainerTemporary(tab)),
    // A group the broom made (and you haven't renamed) is the broom's to tidy.
    automatic: !!tab.group && !tab.group.isZenFolder && tab.group.getAttribute("lima-automatic-group") === tab.group.label,
    arranged: isArranged(tab),
    // What the page says it is, and its words' fingerprint (identities()).
    ...identityOf(tab, url),
    // A tab still loading isn't a new tab you never used, even while it
    // shows a blank page: it's on its way somewhere.
    blank: !tab.selected && !has("busy") && isBlankTab({ url, historyLength: url && !/^about:(blank|newtab|home|privatebrowsing)$/.test(url) ? 2 : historyLength(tab) }),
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
const isLive = folder => !!folder.isLiveFolder || [...folder.querySelectorAll("zen-folder")].some(child => child.isLiveFolder);
/** Containers (LimaContainers) are kept too: Cleanup never files tabs into
 * or out of one, merges or removes it, as that would change whose cookies
 * and sign-ins a page has. Duplicates are only ever within one container. */
const isContainer = folder => folder.hasAttribute?.("lima-container") || !!folder.closest?.("zen-folder[lima-container]")
  || !!folder.querySelector?.("zen-folder[lima-container]");
const isKept = folder => isLive(folder) || isContainer(folder);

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
  return { tabs, result: analyze(tabs.map(tab => plainTab(win, tab, includeState)),
    { folders: folders.map(plainFolder), revisit: lazy.LimaLearning.cachedRevisits(),
      ...folder ? { scope: folder.id, scopeLabel: String(folder.label ?? "") } : {} }) };
}

/** The reviewed `changes` that still apply in `scope`, for applySuggestions. */
function stillApplies(win, scope, changes, reviewedAt = 0) {
  const folder = scope && win.document.getElementById(scope);
  if (scope && !folder?.isZenFolder) throw new Error("That folder is gone.");
  const open = new Map(spaceTabs(win).map(tab => [tabId(tab), tab]));
  const inScope = new Map((folder ? folderTabs(win, folder) : [...open.values()]).map(tab => [tabId(tab), tab]));
  const live = tab => tab?.isConnected && !tab.closing;
  return changes.filter(change => {
    if (!change.tabId) return true;
    const tab = inScope.get(change.tabId);
    if (!live(tab)) return false;
    // A tab that went to another page since isn't the one you reviewed.
    if (change.url !== null && pageKey(lazy.tabURL(tab) ?? "") !== pageKey(change.url)) return false;
    // A copy closes only while the one that stays is still open.
    if (change.keepTabId && !live(open.get(change.keepTabId))) return false;
    // Used since you looked: it isn't idle, or an unused new tab, any more.
    const idle = ["archive", "unload"].includes(change.action) || change.action === "close" && !change.keepTabId && !/^https?:/.test(change.url ?? "");
    if (idle && reviewedAt && (tab.lastAccessed || 0) > reviewedAt) return false;
    return true;
  });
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
    // Every change attempted, in order, and whether it took: what Undo and
    // diagnostics read after a run that stopped part way.
    log: [],
  };
}

/** Test hook: the change after `after` more succeed fails, as a Zen call
 * that throws would. Cleared once it fires. */
const fault = { after: null };

/** Makes one change in a run and writes it to the run's log. Throws what
 * the change threw, after logging it. */
function step(run, action, node, change) {
  const entry = { seq: run.log.length + 1, action, key: node ? rowKey(node) : null, ok: false };
  run.log.push(entry);
  if (fault.after !== null && fault.after-- <= 0) {
    fault.after = null;
    entry.error = "injected failure";
    throw new Error("injected failure");
  }
  try {
    const result = change();
    entry.ok = result !== false;
    return result;
  } catch (error) {
    entry.error = String(error?.message ?? error);
    throw error;
  }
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

/** Cleanup groups loose tabs by meaning too (Settings → Organization). */
export const SEMANTIC_PREF = "lima.cleanup.similar";
/** The longest Cleanup waits for the Mac's language model. */
const SIMILARITY_MS = 800;

/** How alike `tabs` are, from the Mac's own language model in the runtime
 * (titles and addresses only, never from a private window), as { ids,
 * scores }. Null when it's off, unavailable or slow: Cleanup then goes by
 * shared words alone. */
async function tabSimilarity(tabs) {
  if (tabs.length < 2 || !Services.prefs.getBoolPref(SEMANTIC_PREF, true)) return null;
  const chosen = tabs.slice(0, 200);
  try {
    const result = await Promise.race([
      lazy.LimaBridge.request("tabs.similarity", { texts: chosen.map(similarityText) }),
      new Promise(resolve => lazy.setTimeout(() => resolve(null), SIMILARITY_MS)),
    ]);
    if (!result?.available || !Array.isArray(result.scores)) return null;
    return { ids: chosen.map(tab => tab.id), scores: result.scores };
  } catch (error) {
    Services.console.logStringMessage(`[lima] cleanup similarity: ${error}`);
    return null;
  }
}

/** Gets the Mac's language model ready, before the broom is clicked (its
 * pointer is on it). Nothing about your tabs is sent. */
export function prepareTabSimilarity() {
  if (!Services.prefs.getBoolPref(SEMANTIC_PREF, true)) return;
  lazy.LimaBridge.request("tabs.similarity", { texts: [] }).catch(() => {});
}

/** Folders in this window's space that Cleanup may file into: yours, not
 * live ones, as [{ id, label, kept }]. */
export function fileableFolders(win) {
  const space = LimaZen.activeSpace(win);
  return [...space?.querySelectorAll("zen-folder") ?? []].filter(folder => folder.isZenFolder && !isKept(folder))
    .map(folder => ({ id: folder.id, label: String(folder.label ?? ""), kept: false }));
}

/** A new group flashes after the gather motion (220 ms) brings its rows in. */
const GROUP_FLASH_AFTER_MS = 240;

/** One of a container's temporary tabs (LimaContainers): pinned in its
 * folder only because Zen's folders hold pinned tabs, and as temporary as a
 * loose tab. */
function isContainerTemporary(tab) {
  return tab.hasAttribute(TEMPORARY_ATTR) && tab.pinned && !!tab.closest?.("zen-folder[lima-container]");
}

/** The tab you're looking at, with the rest of its split view. */
function visibleTabs(win) {
  const current = win.gBrowser.selectedTab;
  const visible = new Set([current]);
  if (current?.group?.hasAttribute("split-view-group")) for (const tab of contents(current.group)) visible.add(tab);
  return visible;
}

/** Not kept: below the Tabs header, outside Essentials, pinned tabs and
 * folders (a split view there counts too), or one of a container's
 * temporary tabs. */
function isTemporary(tab) {
  if (isContainerTemporary(tab)) return true;
  if (tab.pinned || tab.hasAttribute("zen-essential")) return false;
  for (let group = tab.group; group; group = group.group) if (group.isZenFolder) return false;
  return true;
}

/** Whether a Clear All closes this tab: the window's, the ones below its Tabs
 * header; a container's (`within`, its folder), that container's own. */
const clears = (tab, within = null) => isTemporary(tab) && (within ? within.contains(tab) : !isContainerTemporary(tab));

/** Which tabs (as plainTab gives them) a broom tidies: a container's own
 * (its temporary tabs in the folder `within`), or the ones below the Tabs
 * header, never a container's. */
function reach(win, within) {
  if (!within) return tab => !tab.containerTemp;
  const ids = new Set(spaceTabs(win).filter(tab => within.contains(tab) && isContainerTemporary(tab)).map(tabId));
  return tab => !!tab.containerTemp && ids.has(tab.id);
}

/** The temporary groups there: a container's, or those below the header. */
const groupsIn = (win, within, selector = "") => within
  ? [...within.querySelectorAll(`tab-group:not([split-view-group])${selector}`)] : LimaZen.temporaryGroups(win, selector);

export const LimaTabCleanup = {
  /** Review cleanup for the selected folder or the current window. */
  analyze(win, scope, { layout = false } = {}) {
    notPrivate(win);
    const { scopes, around } = scopesFor(win, scope);
    const chosen = scope === null ? null : around?.id ?? (scope ? null : scopes.at(-1).id);
    const { result } = analyzeScope(win, chosen);
    // Pages read now count as the same article next time Review looks.
    readIdentities(win).catch(() => {});
    for (const change of result.suggestions.flatMap(suggestion => suggestion.changes)) change.key = changeKey(change);
    return { ...result, reviewedAt: Date.now(), recent: this.recent(win), scope: chosen, scopes, scopeTitle: scopes.find(item => item.id === chosen)?.label ?? scopes[0].label,
      ...layout ? { layout: sidebarLayout(win, chosen ? win.document.getElementById(chosen) : null) } : {} };
  },

  /** The broom, in one click: closes exact duplicates and new tabs never
   * used, files tabs into folders whose rules you enabled, gathers two or
   * more related temporary tabs into named groups, and removes temporary
   * groups left empty. Tabs you arranged by hand, saved tabs and protected
   * tabs stay. Every change is checked again just before it's made, and the
   * whole run, in one motion, is one Undo. `within` (a container's folder)
   * keeps it to that container's temporary tabs, which never leave it: no
   * folder rules, no learned filing. */
  async tidy(win, { groupOnly = false, within = null } = {}) {
    notPrivate(win);
    const all = (state = false) => spaceTabs(win).map(tab => plainTab(win, tab, state));
    const mine = reach(win, within);
    // How alike the loose tabs are, and where what Lima learned would file
    // them (Settings → Privacy, off until you turn it on), asked once,
    // before anything moves.
    const loose = all().filter(tab => movable(tab) && mine(tab));
    const [scores, placements] = await Promise.all([tabSimilarity(loose),
      groupOnly || within ? {} : lazy.LimaLearning.placements(win, loose, fileableFolders(win)), refreshDownloads(), groupOnly ? 0 : readIdentities(win)]);
    let planned = [];
    const counts = { filed: 0, learned: 0, learnedTabs: [], sorted: 0, groups: 0, emptyGroups: 0, copies: 0, hits: new Set(), made: new Set() };
    const done = await this.apply(win, () => (planned = groupOnly ? [] : automaticChanges(all(true)).filter(change => !within || mine({ id: change.tabId, containerTemp: true }))), {
      rows: [...spaceTabs(win).filter(tab => plainTab(win, tab).temporary), ...groupsIn(win, within)],
      then: (run, done) => this.gather(win, { groupOnly, within, counts, all, scores, placements, run, done }),
    });
    const run = cleanups.get(win).get(done.id);
    // Undoing this run teaches Lima those folders were wrong for those tabs.
    run.learned = counts.learnedTabs;
    const closedKeys = new Set(run.closed.map(item => item.key));
    const closedAs = kind => planned.filter(change => change.kind === kind && closedKeys.has(`tab:${change.tabId}`)).length;
    // A folder that took a tab by its rule lights up as the tab lands.
    for (const folder of counts.hits) lazy.flashRuleFolder(win, folder);
    // A group that appeared among the temporary tabs glows lime like a small
    // alert light, once the rows have gathered into it.
    const made = [...counts.made];
    if (made.length) {
      win.setTimeout(() => { for (const group of made) if (group.isConnected) lazy.LimaSignal.flash(group); }, GROUP_FLASH_AFTER_MS);
      lazy.haptic(win, "group");
    }
    run.newGroups = made.length;
    finishRun(win, run);
    run.done = { ...done, filed: done.filed + counts.filed, learned: counts.learned, sorted: counts.sorted, duplicates: closedAs("duplicates") + counts.copies, blank: closedAs("blank"),
      emptyGroups: counts.emptyGroups };
    run.changed ||= counts.learned > 0;
    run.changed ||= counts.emptyGroups > 0;
    return { ...run.done, categories: counts.groups };
  },

  /** The broom's moves, made inside its run: tabs into folders by your
   * rules, related tabs into named groups, and empty groups removed. A tab
   * whose page is already in the folder it would go to isn't filed again:
   * it closes as a duplicate, in the same run, so its Undo brings it back. */
  gather(win, { groupOnly, within = null, counts, all: every, scores = null, placements = {}, run = null, done = null }) {
    const byId = new Map(spaceTabs(win).map(tab => [tabId(tab), tab]));
    const mine = reach(win, within);
    const all = () => every().filter(mine);
    // What each folder already holds, as it is now (a tab filed a moment
    // ago counts too), and the loose copies to close instead of filing.
    const plain = new Map(every().map(tab => [tab.id, tab]));
    const saved = tab => ({ ...plain.get(tabId(tab)) ?? { id: tabId(tab), url: lazy.tabURL(tab) ?? "" }, initialUrl: tab._zenPinnedInitialState?.entry?.url });
    const copies = [];
    /** True when `tab` stays out of `folder`: a copy of what's there. */
    const alreadyThere = (tab, folder) => {
      if (!run) return false;
      const held = spaceTabs(win).filter(other => other !== tab && !other.closing && folder.contains(other)).map(saved);
      if (!copyInFolder(saved(tab), held)) return false;
      // A copy you're on, typing in or in a call stays where it is.
      if (!protection(plainTab(win, tab, true))) copies.push(tab);
      return true;
    };
    const automatic = () => groupsIn(win, within, "[lima-automatic-group]")
      .filter(group => group.isConnected && group.getAttribute("lima-automatic-group") === group.label);
    const rules = groupOnly || within ? [] : lazy.matchingRules(win);
    const ruled = new Set();
    if (rules.length) {
      for (const candidate of all()) {
        if (!movable(candidate)) continue;
        // The narrowest matching rule wins; two equally narrow ones file nothing.
        const { chosen } = pickRule(rules.filter(({ rule }) => matchesFolderRule(candidate, rule)));
        if (!chosen) continue;
        const tab = byId.get(candidate.id);
        const folder = chosen.folder;
        if (alreadyThere(tab, folder)) { ruled.add(candidate.id); continue; }
        putAt(win, tab, { ...placeOf(tab), parent: folder.id, pinned: true, before: [], after: [] });
        ruled.add(candidate.id);
        counts.hits.add(folder);
        counts.filed++;
      }
    }
    // Then what Lima learned from where you file tabs, for tabs no rule
    // took, into folders you made (never a live folder, never a new one).
    if (!groupOnly && counts.learnedTabs && Object.keys(placements ?? {}).length) {
      const doc = win.document;
      for (const filing of learnedFilings(all().filter(movable), { placements, ruled, folders: fileableFolders(win) })) {
        const tab = byId.get(filing.tabId);
        const folder = doc.getElementById(filing.folder);
        if (!tab?.isConnected || tab.closing || !folder?.isZenFolder || isKept(folder)) continue;
        if (alreadyThere(tab, folder)) continue;
        putAt(win, tab, { ...placeOf(tab), parent: folder.id, pinned: true, before: [], after: [] });
        lazy.LimaLearning.placed(tab, folder.id);
        counts.learnedTabs.push({ url: lazy.tabURL(tab) ?? "", title: tab.label ?? "", folder: folder.id });
        counts.hits.add(folder);
        counts.learned++;
      }
    }
    if (copies.length) {
      const closed = closeTabs(win, run, copies, "cleanup");
      counts.copies += closed;
      if (done) done.closed += closed;
    }
    const existing = new Map(automatic().filter(group => contents(group).length).map(group => [group.label, group]));
    const tabs = all();
    const similar = Services.prefs.getBoolPref(SEMANTIC_PREF, true) ? similarityFrom(tabs, scores ?? {}) : null;
    for (const [label, plain] of categorize(tabs, new Set(existing.keys()), { similar })) {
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
        if (group) counts.made?.add(group);
        // Folded, so the sidebar reads as a few named groups. The one
        // holding the tab you're on stays open.
        if (group && !list.includes(win.gBrowser.selectedTab)) group.collapsed = true;
      }
      counts.sorted += joining.filter(tab => tab.group === group).length;
      if (group) counts.groups++;
    }
    // Temporary groups with nothing left in them (split views excepted).
    for (const group of groupOnly ? [] : groupsIn(win, within)) {
      if (!group.isConnected || contents(group).length) continue;
      group.remove();
      counts.emptyGroups++;
    }
    if (counts.emptyGroups) win.gBrowser.tabContainer._invalidateCachedTabs?.();
  },

  /** Archives the idle temporary tabs offered by the review. */
  archiveInactive(win, { within = null } = {}) {
    const review = this.analyze(win, null);
    const mine = reach(win, within);
    const keys = review.suggestions.find(item => item.id === "archive")?.changes.filter(change => !within || mine({ id: change.tabId, containerTemp: true })).map(change => change.key) ?? [];
    return this.applySuggestions(win, null, keys);
  },

  /** Clear All: closes every temporary tab and group in this window. What
   * stays is the tab you're looking at (with the rest of its split view)
   * and work in progress, by the one rule every clear and Cleanup share
   * (workInProgress in ui/tab-cleanup.sys.mjs): calls, live or in the ten
   * minutes after one, sound playing, downloads, typed text and sign-ins.
   * Essentials, pinned tabs and folders aren't temporary; a container's
   * temporary tabs are. Undo reopens everything, in its groups. `only`
   * limits it to the tabs Review showed you, `within` to one container's. */
  async clear(win, { only = null, within = null } = {}) {
    await refreshDownloads();
    const visible = visibleTabs(win);
    const kinds = new Map();
    const working = tab => {
      if (!kinds.has(tab)) kinds.set(tab, workInProgress(plainTab(win, tab, copiesOf(tab).some(isLoaded))));
      return kinds.get(tab);
    };
    const wanted = only && new Set(only);
    const candidates = () => spaceTabs(win).filter(tab => clears(tab, within) && (!wanted || wanted.has(tabId(tab))));
    const done = await this.apply(win, () => candidates().map(tab => ({ tabId: tabId(tab), url: lazy.tabURL(tab) ?? "", action: "close" })),
      { closeReason: "clear", keep: tab => visible.has(tab) || !!working(tab) });
    // What stayed for its work, so the sidebar can mark each for a moment
    // and the toast can say "2 kept: 1 call, 1 playing".
    const keptTabs = [...kinds].filter(([tab, kind]) => kind && tab.isConnected && !tab.closing).map(([tab]) => tab);
    const kept = {};
    for (const tab of keptTabs) kept[kinds.get(tab)] = (kept[kinds.get(tab)] ?? 0) + 1;
    const calls = (kept.call ?? 0) + (kept.recentCall ?? 0);
    return { ...done, calls, typed: kept.typed ?? 0, kept: keptTabs.length, keptKinds: kept, keptTabs };
  },

  /** What Clear All would do now, for Review Cleanup: the temporary tabs it
   * would close, and the ones it would keep, with why. */
  async clearPlan(win) {
    await refreshDownloads();
    const visible = visibleTabs(win);
    const closes = [], keeps = [];
    for (const tab of spaceTabs(win).filter(tab => clears(tab))) {
      const plain = plainTab(win, tab, copiesOf(tab).some(isLoaded));
      const kind = visible.has(tab) ? "selected" : workInProgress(plain);
      if (kind) keeps.push({ id: plain.id, title: plain.title, reason: kind === "selected" ? "You're on this tab" : workReason(kind) });
      else closes.push({ tabId: plain.id, title: plain.title, url: plain.url });
    }
    return { changes: closes, protected: keeps, total: closes.length + keeps.length };
  },

  /** Applies the suggestions you chose, by key: the changes as you
   * reviewed them, each checked again just before it's made (still the same
   * page, the copy that stays still open, not in use now, not used since
   * `reviewedAt` when it would archive, unload or close an unused tab).
   * `skipped` counts the ones that no longer apply.
   *
   * It used to look at the tabs afresh and make only changes that came out
   * exactly the same. Reviewing reads each page's own address afterwards,
   * and pages finish loading and retitle themselves, so in a window of
   * loaded tabs most changes came out slightly different and every one was
   * skipped: "Nothing changed. 6 changes no longer applied". */
  async applySuggestions(win, scope, keys, { reviewedAt = 0 } = {}) {
    notPrivate(win);
    await refreshDownloads();
    const chosen = [...new Set(keys)];
    const reviewed = chosen.map(changeFromKey).filter(Boolean);
    const done = await this.apply(win, () => stillApplies(win, scope, reviewed, reviewedAt));
    return { ...done, skipped: Math.max(0, chosen.length - Object.keys(nothingDone()).reduce((sum, name) => sum + done[name], 0)) };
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
    const attempt = (action, change, node = null) => {
      try { if (step(run, action, node, change) !== false) did(action); } catch (error) { done.failed = (done.failed ?? 0) + 1; Services.console.logStringMessage(`[lima] cleanup ${action}: ${error}`); }
    };
    const play = captureSidebar(win, { motion: closeReason === "clear" ? "sweep" : "gather" });
    const emptied = [];
    const grouped = new Map();
    // One transaction: whatever happens below, the run is recorded with its
    // log, so Undo puts back exactly what changed even if a step fails.
    let recorded = false;
    try {
    for (const { action, tab, folder, target, destination } of ready) {
      if (action === "unload") attempt(action, () => win.gBrowser.discardBrowser(tab) ? void run.unloaded.push({ key: rowKey(tab), url: lazy.tabURL(tab) }) : false, tab);
      else if (action === "rename" && destination) {
        attempt(action, () => {
          run.renamed.push({ key: rowKey(tab), label: tab.label, after: destination });
          tab.zenStaticLabel = destination;
          win.gBrowser._setTabLabel(tab, destination, { _zenChangeLabelFlag: true });
        }, tab);
      } else if (action === "file") attempt(action, () => putAt(win, tab, { ...placeOf(tab), parent: target.id, pinned: true, before: [], after: [] }), tab);
      else if (action === "group" && destination) {
        // A new folder inside the folder you reviewed, or a group of temporary tabs.
        const at = JSON.stringify([ready.find(change => change.tab === tab)?.parent ?? null, destination]);
        grouped.set(at, [...grouped.get(at) ?? [], tab]);
      }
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
        }, folder);
      }
    }
    for (const [at, tabs] of grouped) {
      const [parent, label] = JSON.parse(at);
      // A folder is for two or more tabs; one left on its own stays put.
      if (tabs.length < 2) continue;
      try {
        const home = parent && doc.getElementById(parent);
        if (parent && (!home?.isZenFolder || isKept(home))) continue;
        const place = parent ? { ...placeOf(tabs[0]), key: null } : null;
        const folder = step(run, "group", tabs[0], () => win.gZenFolders.createFolder(tabs, { label, collapsed: true }));
        if (!folder) continue;
        if (place) putAt(win, folder, { ...place, parent, pinned: true });
        run.created.push({ id: folder.id, label });
        did("group", tabs.filter(tab => tab.group === folder).length);
      } catch (error) { done.failed = (done.failed ?? 0) + 1; Services.console.logStringMessage(`[lima] cleanup folder: ${error}`); }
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
    recorded = true;
    } finally {
      if (!recorded) {
        try { play(); } catch {}
        finishRun(win, run);
        run.done = done;
      }
    }
    for (const folder of emptied) await removeEmptyFolder(win, folder).catch(error => Services.console.logStringMessage(`[lima] cleanup folder: ${error}`));
    if (emptied.length) win.limaRelayoutFolders?.();
    if (run.closed.length) await flush();
    // The session file follows at once, so a crash right after a bulk change
    // never brings back tabs it closed or moved (they're in Rewind).
    persistSession();
    run.done = done;
    return { id: run.id, ...done };
  },

  /** Close Folder and Tabs (or Archive): closes the folder's tabs, keeping
   * any in use, and removes the folder and the folders inside it once
   * empty. Undo brings back the folders and the tabs, in place. Archived
   * tabs are in History → Recently Closed and Archived. */
  async closeFolder(win, folder, { archive = false } = {}) {
    if (!folder?.isZenFolder || !folder.isConnected) throw new Error("That folder is gone.");
    if (isLive(folder)) throw new Error("A live folder keeps its own tabs.");
    return this.closeFolders(win, [folder], { archive });
  },

  /** Delete Selected: several folders, with their tabs and the folders
   * inside them, and `tabs` chosen alongside, in one run with one Undo that
   * brings back each folder's name, icon, colour, nesting and order with its
   * tabs. Close Folder's rule for what stays applies (calls, playing,
   * downloading, typed text, sign-ins: workInProgress), except that a tab
   * you chose goes even when you're on it or it's pinned. A folder that
   * still holds a kept tab stays. */
  async closeFolders(win, folders, { tabs: chosen = [], archive = false } = {}) {
    folders = folders.filter(folder => folder?.isZenFolder && folder.isConnected && !isLive(folder));
    if (archive) notPrivate(win);
    await refreshDownloads();
    const inside = new Set(folders.flatMap(folder => folderTabs(win, folder)));
    const loose = chosen.filter(tab => tab?.isConnected && !tab.closing && !inside.has(tab));
    const tabs = [...inside, ...loose];
    const nested = [...new Set(folders.flatMap(folder => [...folder.querySelectorAll("zen-folder")]))].filter(item => !folders.includes(item));
    await savePages(win, tabs);
    const closable = [...inside].filter(tab => !protection({ ...plainTab(win, tab, true), pinned: false }))
      .concat(loose.filter(tab => !workInProgress(plainTab(win, tab, true))));
    const run = startRun([...folders, ...nested, ...tabs]);
    const play = captureSidebar(win, { motion: "sweep" });
    const closed = closeTabs(win, run, closable, archive ? "archive" : "folder");
    play();
    // Innermost first, so each folder is empty by the time its turn comes.
    const order = [...folders, ...nested].sort((a, b) => (a.compareDocumentPosition(b) & 4 ? 1 : -1));
    for (const item of order) {
      // A container stays when its tabs close (Delete Container removes it).
      if (item.hasAttribute("lima-container")) continue;
      const saved = describeGroup(item);
      if (await removeEmptyFolder(win, item).catch(() => false)) run.removed.push(saved);
    }
    win.limaRelayoutFolders?.();
    finishRun(win, run);
    run.done = { ...nothingDone(), [archive ? "archived" : "closed"]: closed, removed: run.removed.length };
    if (run.closed.length) await flush();
    persistSession();
    return { id: run.id, closed, kept: tabs.length - closed, removed: run.removed.length,
      folders: folders.filter(folder => run.removed.some(saved => saved.id === folder.id)).length };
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

  /** Duplicate: a copy of the folder, with the folders inside it, just
   * below it. The copies don't load until you open them, and each keeps
   * its page's history. Undo removes the copy. */
  duplicateFolder(win, folder) {
    if (!folder?.isZenFolder || !folder.isConnected) throw new Error("That folder is gone.");
    if (isKept(folder)) throw new Error("A live folder keeps its own tabs.");
    const space = LimaZen.activeSpaceId(win);
    const run = startRun([]);
    const copies = [];
    const copyTab = tab => {
      let state = null;
      try { state = JSON.parse(lazy.SessionStore.getTabState(tab)); } catch {}
      const url = lazy.tabURL(tab) ?? "about:blank";
      const copy = win.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}), createLazyBrowser: true,
        inBackground: true, skipAnimation: true, userContextId: Number(tab.getAttribute("usercontextid")) || 0, lazyTabTitle: lazy.tabTitle(tab) });
      if (state?.entries?.length) {
        try { lazy.SessionStore.setTabState(copy, { ...state, groupId: undefined, hidden: false, pinned: false, zenEssential: false, zenSyncId: undefined, zenPinnedId: undefined }); } catch {}
      }
      if (typeof tab.zenStaticLabel === "string" && tab.zenStaticLabel) {
        copy.zenStaticLabel = tab.zenStaticLabel;
        win.gBrowser._setTabLabel(copy, tab.zenStaticLabel, { _zenChangeLabelFlag: true });
      }
      copies.push(rowKey(copy));
      return copy;
    };
    const play = captureSidebar(win, { motion: "gather" });
    const copyFolder = (source, place) => {
      const items = contents(source);
      // A split view inside comes along as its tabs.
      const tabs = items.flatMap(item => item.localName === "tab" ? [item] : !item.isZenFolder ? contents(item).filter(node => node.localName === "tab") : [])
        .filter(tab => !tab.hasAttribute("zen-essential")).map(copyTab);
      const made = win.gZenFolders.createFolder(tabs, { label: String(source.label ?? ""), workspaceId: space, collapsed: true });
      if (!made) throw new Error("Couldn't make the copy.");
      try { if (source.iconURL) win.gZenFolders.setFolderUserIcon(made, source.iconURL); } catch {}
      putAt(win, made, { ...place, key: rowKey(made) });
      run.created.push({ id: made.id, label: String(made.label ?? "") });
      for (const child of items.filter(item => item.isZenFolder && !isKept(item))) {
        copyFolder(child, { parent: made.id, space, pinned: true, before: [], after: [] });
      }
      return made;
    };
    let made;
    try {
      const at = placeOf(folder);
      made = copyFolder(folder, { parent: at.parent, space, pinned: true, before: at.before, after: [rowKey(folder)] });
      made.collapsed = folder.collapsed;
    } finally { play(); }
    run.copies = copies;
    finishRun(win, run);
    run.changed = true;
    run.done = { ...nothingDone(), grouped: copies.length };
    return { id: run.id, folder: made, tabs: copies.length, folders: run.created.length };
  },

  /** Moves folders or tabs somewhere else (`place` as in LimaSidebarPlaces),
   * as one Undo. Used by Move to Folder. */
  async moveRows(win, rows, place) {
    const run = startRun(rows);
    const play = captureSidebar(win, { motion: "move" });
    try {
      for (const row of rows) step(run, "file", row, () => putAt(win, row, { ...placeOf(row), ...place, before: [], after: [] }));
    } catch (error) {
      // All or nothing: put back the rows already moved, then say so.
      finishRun(win, run);
      run.done = nothingDone();
      try { await this.undoRun(win, run); } catch {}
      cleanups.get(win)?.delete(run.id);
      play();
      throw new Error(`Nothing was moved: ${error.message ?? error}`);
    }
    play();
    finishRun(win, run);
    run.done = { ...nothingDone(), filed: rows.length };
    return { id: run.id };
  },

  /** A run's log: each change it tried, in order, and whether it took. */
  runLog(win, id) {
    return (cleanups.get(win)?.get(id)?.log ?? []).map(entry => ({ ...entry }));
  },

  /** Test hook: the change after `after` more succeed throws. */
  failAfter(after) { fault.after = after; },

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
    const learned = run.learned ?? [];
    try {
      const done = await this.undoRun(win, run);
      // You undid filings Lima made from what it learned: a correction.
      if (learned.length) lazy.LimaLearning.undone(win, learned);
      return done;
    } finally { run.undoing = false; }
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
    // (A folder that held only folders comes back for them.)
    const removedKeys = new Set(run.removed.map(saved => `group:${saved.id}`));
    run.removed = each(run.removed.sort((a, b) => run.places.findIndex(place => place.key === `group:${a.id}`) - run.places.findIndex(place => place.key === `group:${b.id}`)),
      "Bring back a folder", saved => {
        const held = run.places.filter(place => place.parent === saved.id);
        if (doc.getElementById(saved.id)) return;
        if (held.length && !held.some(place => still.has(place.key) || removedKeys.has(place.key) || run.closed.some(item => item.key === place.key))) { kept++; return; }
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
        putAt(win, node, { ...group.place, pinned: !!place.pinned });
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
    // Tabs the run copied (Duplicate) close again, if they're still in its folders.
    const madeIds = new Set(run.created.map(item => item.id));
    const copies = (run.copies ?? []).map(key => rows.get(key)).filter(tab => tab && !tab.closing && madeIds.has(tab.group?.id));
    for (const tab of copies) tab.setAttribute("lima-unrecorded", "");
    if (copies.length) win.gBrowser.removeTabs(copies, { animate: false, skipPermitUnload: true });
    // Folders the run made go if they're empty and you haven't renamed them.
    for (const made of run.created.toReversed()) {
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

// The operations journal (Report Issue): each Cleanup, Clear All, move and
// Undo, with its counts, how it went and how long it took. Counts only:
// what moved is named by site, never by title or address.
const countWords = done => {
  const counts = Object.entries(done ?? {}).filter(([key, value]) => typeof value === "number" && value > 0 && /^[a-z]+$/i.test(key));
  return counts.length ? ` (${counts.slice(0, 6).map(([key, value]) => `${key} ${value}`).join(", ")})` : "";
};
for (const [name, label] of [["tidy", "Cleanup"], ["clear", "Clear All"], ["applySuggestions", "Review Cleanup"], ["undo", "Undo"],
  ["closeFolders", "Close Folder"], ["moveRows", "Move to Folder"]]) {
  const run = LimaTabCleanup[name];
  LimaTabCleanup[name] = async function (win, ...rest) {
    const at = Date.now();
    const what = name === "moveRows" ? ` ${lazy.LimaOps.describeTabs(rest[0])}` : "";
    try {
      const done = await run.call(this, win, ...rest);
      lazy.LimaOps.note("cleanup", `${label}${what}${countWords(done)}`, { win, outcome: "ok", ms: Date.now() - at });
      return done;
    } catch (error) {
      lazy.LimaOps.note("cleanup", `${label}${what}`, { win, outcome: "failed", ms: Date.now() - at });
      throw error;
    }
  };
}
