/* Tab previews: one small card with the page's picture, when you last
 * looked at it, its energy use and whether it just came back from snooze.
 *
 * Pictures Lima already has (Settings → Appearance → Tab
 * Previews, off by default: Firefox's `browser.tabs.hoverPreview.enabled`).
 *
 * Firefox's preview pictures a loaded tab live. An unloaded tab gets no
 * picture, because taking one would mean loading it. Lima fills that gap
 * with the picture it kept as you left the tab, or Browsing Rewind's picture
 * of that address. Nothing loads or wakes for a preview.
 *
 * Last-seen pictures: as you leave a tab (switch away from it), Lima keeps
 * one small picture of it as it was on screen, so every tab you've looked
 * at has a preview, whatever Rewind's own picture setting is. Each is a
 * 240 × 150 WebP of about 10 KB, kept in memory only (never on disk; Rewind
 * keeps its own), at most 400 pictures and 8 MB for all windows together,
 * the least recently seen dropped first, and a tab's goes when the tab
 * closes or Clear History clears its site. When Rewind has just taken a
 * picture of the same page, that one is reused instead of drawing another.
 * Never in a private window, the vault, an excluded or throwaway container,
 * an excluded site or a sensitive page (sign-in, bank, mail, health): the
 * pages Rewind and LimaReadIndex skip (ui/tab-preview.sys.mjs).
 *
 * For other features (Lima Search's preview, the tab switcher):
 *
 *   const { LimaTabPreview } = ChromeUtils.importESModule("resource://lima/LimaTabPreview.sys.mjs");
 *   LimaTabPreview.pictureFor(tab);   // → "data:image/webp;base64,…" or null, synchronously
 *   await cachedPicture(win, tab);    // an unloaded tab's picture, falling back to Rewind's store
 *
 * `pictureFor` answers only for the address the tab shows now and only
 * while the page may still be pictured (a site excluded since is not). */

import { energyLabel } from "resource://lima/LimaEnergy.sys.mjs";
import { PictureCache, previewAllowed } from "resource://lima/ui/tab-preview.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaEnergy: "resource://lima/LimaEnergy.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  featuresFor: "resource://lima/LimaRecall.sys.mjs",
  pictureExcluded: "resource://lima/LimaBrowsingRewind.sys.mjs",
  sensitiveURL: "resource://lima/ui/rewind-privacy.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  thumbnailAllowed: "resource://lima/LimaBrowsingRewind.sys.mjs",
});

const PREF = "browser.tabs.hoverPreview.enabled";
const HTML = "http://www.w3.org/1999/xhtml";
const WIDTH = 240, HEIGHT = 150;
/** A picture Rewind took this recently of the same page is reused. */
const FRESH_MS = 60_000;

/** One cache for every window: tab → { url, data, at }. */
const pictures = new PictureCache();

/** Whether `tab`, showing `url`, may keep a last-seen picture. An unloaded
 * tab's browser isn't touched (that could load it): its container and
 * window were checked when the picture was taken, and only the address
 * rules are checked again. */
function mayPicture(tab, url) {
  if (!tab || !url) return false;
  let reason = null;
  if (!tab.hasAttribute("pending")) {
    reason = "private";
    try { reason = lazy.featuresFor(tab.linkedBrowser, url).reason ?? null; } catch {}
  }
  let excluded = true;
  try { excluded = lazy.pictureExcluded(url); } catch {}
  return previewAllowed({ url, reason, sensitive: lazy.sensitiveURL(url), excluded });
}

/** Draws the tab as it is on screen into a small WebP data URL, or null. */
async function snapshot(win, tab) {
  const browser = tab.linkedBrowser;
  const global = browser?.browsingContext?.currentWindowGlobal;
  const width = browser?.clientWidth || 0, height = browser?.clientHeight || 0;
  if (!global || width < 50 || height < 50) return null;
  const source = Math.min(height, width * HEIGHT / WIDTH);
  const bitmap = await global.drawSnapshot(new win.DOMRect(0, 0, width, source), WIDTH / width, "white");
  const canvas = win.document.createElementNS(HTML, "canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, WIDTH, HEIGHT);
  context.drawImage(bitmap, 0, 0, WIDTH, bitmap.height * WIDTH / bitmap.width);
  bitmap.close?.();
  for (const quality of [0.6, 0.4]) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", quality));
    if (!blob) return null;
    if (blob.size > 24_000) continue;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${blob.type};base64,${win.btoa(binary)}`;
  }
  return null;
}

/** Keeps the picture of `tab` as you leave it. Resolves to it, or null. */
async function keepLastSeen(win, tab) {
  try {
    if (!tab?.isConnected || tab.closing || !tab.linkedPanel || tab.hasAttribute("pending") || tab.hasAttribute("zen-empty-tab")) return null;
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
    const url = lazy.tabURL(tab) ?? "";
    if (!mayPicture(tab, url)) { pictures.delete(tab); return null; }
    // One picture a minute per page is plenty: switching back and forth
    // doesn't draw it again.
    const kept = pictures.get(tab);
    if (kept?.url === url && Date.now() - kept.at < FRESH_MS) return kept.data;
    // Rewind's picture of this page, if it has a fresh one, is the same picture.
    const rewind = tab.limaThumbnail;
    if (rewind?.url === url && rewind.data && Date.now() - rewind.at < FRESH_MS) {
      pictures.set(tab, { url, data: rewind.data, at: rewind.at });
      return rewind.data;
    }
    const data = await snapshot(win, tab);
    if (!data || !tab.isConnected || tab.closing || lazy.tabURL(tab) !== url) return null;
    pictures.set(tab, { url, data, at: Date.now() });
    return data;
  } catch {
    return null;
  }
}

const sameSite = (url, host) => { try { const page = new URL(url).hostname; return page === host || page.endsWith(`.${host}`); } catch { return false; } };
let watching = false;
/** Clear History takes the pictures with it, as it does Rewind's. */
function watchHistory() {
  if (watching) return;
  watching = true;
  Services.obs.addObserver(() => pictures.forget(), "browser:purge-session-history");
  Services.obs.addObserver((subject, topic, host) => { if (host) pictures.forget(entry => sameSite(entry.url, host)); }, "browser:purge-session-history-for-domain");
}

export const LimaTabPreview = {
  /** The tab's last-seen picture (a data URL) for the page it shows now, or
   * null. Synchronous; never loads, wakes or pictures anything. */
  pictureFor(tab) {
    if (!tab?.isConnected || tab.closing) return null;
    const win = tab.ownerDocument?.defaultView;
    if (!win || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
    const url = lazy.tabURL(tab) ?? "";
    const kept = pictures.get(tab);
    if (kept?.url === url && mayPicture(tab, url)) return kept.data;
    // Rewind's in-memory picture of the same page, when it has one.
    const rewind = tab.limaThumbnail;
    if (rewind?.url === url && rewind.data && lazy.thumbnailAllowed(url) && mayPicture(tab, url)) return rewind.data;
    return null;
  },

  /** How much the cache holds, for tests and diagnostics. */
  stats() { return { pictures: pictures.size, bytes: pictures.bytes, budget: pictures.budget, max: pictures.max }; },

  /** Keeps `tab`'s picture now, as leaving it would (tests). */
  keep(win, tab) { return keepLastSeen(win, tab); },
};

/** The picture an unloaded tab's preview shows, or null. Never loads the tab. */
export async function cachedPicture(win, tab) {
  if (!tab?.hasAttribute("pending") || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
  const kept = LimaTabPreview.pictureFor(tab);
  if (kept) return kept;
  const url = lazy.tabURL(tab) ?? "";
  if (!lazy.thumbnailAllowed(url)) return null;
  try {
    const media = await lazy.LimaBridge.request("browsing.media", { items: [{ key: "preview", url }] });
    const data = media?.preview?.thumbnail;
    return typeof data === "string" && data.startsWith("data:image/") ? data : null;
  } catch {
    return null;
  }
}

/** "Viewed 2 h ago", "High energy use", "Back from snooze": the preview's
 * small line, from plain facts about the tab. */
export function previewFacts({ selected = false, lastAccessed = 0, woke = false, unloaded = false, energy = null, now = Date.now() } = {}) {
  const parts = [];
  if (woke) parts.push("Back from snooze");
  if (selected) parts.push("Open now");
  else if (lastAccessed > 0) {
    const minutes = Math.max(0, Math.round((now - lastAccessed) / 60_000));
    parts.push(minutes < 1 ? "Viewed just now" : minutes < 60 ? `Viewed ${minutes} min ago`
      : minutes < 48 * 60 ? `Viewed ${Math.round(minutes / 60)} h ago` : `Viewed ${Math.round(minutes / 1440)} days ago`);
  }
  if (unloaded) parts.push("Unloaded");
  else if (energy) parts.push(energyLabel(energy));
  return parts;
}

export function installTabPreview(win) {
  const container = win.gBrowser?.tabContainer;
  if (!container || win.limaTabPreview) return;
  const doc = win.document;
  const state = { tab: null, picture: null };
  win.limaTabPreview = state;

  // Last-seen pictures: one as you leave each tab, dropped when it closes.
  if (!lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    watchHistory();
    container.addEventListener("TabSelect", event => {
      const previous = event.detail?.previousTab;
      // After Rewind's own TabSelect handler, so a picture it takes now can be reused.
      if (previous) win.setTimeout(() => keepLastSeen(win, previous), 0);
    });
    container.addEventListener("TabClose", event => pictures.delete(event.target));
    win.addEventListener("unload", () => { for (const tab of win.gBrowser?.tabs ?? []) pictures.delete(tab); }, { once: true });
  }
  const frame = () => doc.getElementById("tab-preview-panel")?.querySelector(".tab-preview-thumbnail-container") ?? null;

  // Firefox redraws its preview when the tab changes and clears what isn't
  // its own picture; put ours back while the same tab is under the pointer.
  let watcher = null;
  const paint = () => {
    const box = frame();
    if (!box || !state.picture) return;
    if (box.firstChild?.classList?.contains("lima-tab-preview-picture") && box.firstChild.src === state.picture
        && !box.classList.contains("hide-thumbnail")) return;
    const img = doc.createElementNS(HTML, "img");
    img.className = "lima-tab-preview-picture";
    img.alt = "";
    img.src = state.picture;
    box.replaceChildren(img);
    box.classList.remove("hide-thumbnail");
    if (!watcher) {
      watcher = new win.MutationObserver(() => { if (state.picture) paint(); });
      watcher.observe(box, { childList: true, attributes: true, attributeFilter: ["class"] });
    }
  };

  // One small line under the title: when you last looked, how much energy
  // the page is using, and whether it just came back from snooze.
  const meta = () => {
    const panel = doc.getElementById("tab-preview-panel");
    const text = panel?.querySelector(".tab-preview-text-container") ?? panel;
    if (!text) return null;
    let line = text.querySelector(".lima-tab-preview-meta");
    if (!line) {
      line = doc.createElementNS(HTML, "div");
      line.className = "lima-tab-preview-meta";
      text.append(line);
    }
    return line;
  };
  const describe = async tab => {
    const line = meta();
    if (!line) return;
    const parts = previewFacts({ selected: tab.selected, lastAccessed: tab.lastAccessed, woke: tab.hasAttribute("lima-woke"),
      unloaded: tab.hasAttribute("pending") });
    line.textContent = parts.join(" · ");
    if (tab.hasAttribute("pending") || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    const energy = await lazy.LimaEnergy.of(win, tab).catch(() => null);
    if (state.tab !== tab || !energy) return;
    line.textContent = previewFacts({ selected: tab.selected, lastAccessed: tab.lastAccessed, woke: tab.hasAttribute("lima-woke"),
      energy: energy.level }).join(" · ");
  };

  container.addEventListener("TabHoverStart", async event => {
    if (!Services.prefs.getBoolPref(PREF, false)) return;
    const tab = event.target;
    state.tab = tab;
    state.picture = null;
    describe(tab).catch(() => {});
    const picture = await cachedPicture(win, tab);
    if (state.tab !== tab || !picture || !tab.hasAttribute("pending")) return;
    state.picture = picture;
    paint();
  });
  container.addEventListener("TabHoverEnd", event => {
    if (event.target !== state.tab) return;
    state.tab = null;
    state.picture = null;
  });
  win.addEventListener("unload", () => watcher?.disconnect(), { once: true });
}
