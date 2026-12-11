/* Instant restore (roadmap G8; Settings → Browsing, off until you turn it on).
 *
 * When a tab unloads (Lima's or Zen's unload, or macOS running low on
 * memory), Lima first keeps a still copy of the page as it was
 * (LimaSnapshotChild: its HTML, styles and the images already shown, no
 * scripts, nothing that loads), at most 2 MB, encrypted in Lima's store
 * (`snapshots.*`). When you go back to the tab, that copy appears at once in
 * a cover over the tab, scrolled where you left it, while the page loads
 * again underneath; when the page has loaded, the cover fades away (at once
 * under Reduce Motion). The cover runs no script, fetches nothing and can't
 * be clicked: it's a picture.
 *
 * Never for private windows, the vault, throwaway containers or containers
 * and sites excluded in Remember what you read, sign-in, banking and health
 * pages (ui/recall.sys.mjs), or sites excluded from Rewind's pictures.
 * A tab's copy is deleted when the tab closes, and copies of tabs no longer
 * open are cleared once a day when the Mac is idle (LimaBackground). */

import { pageFeatures } from "resource://lima/ui/recall.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBackground: "resource://lima/LimaBackground.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  recallExclusions: "resource://lima/LimaRecall.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
});

export const RESTORE_PREF = "lima.tabs.instantRestore";
export const KEY_VALUE = "lima-snapshot";
/** The snapshot's size cap (characters; the store takes 2 MB of UTF-8). */
export const MAX_CHARS = 1_800_000;
/** How long unloading waits for the copy before it goes ahead without one. */
export const CAPTURE_WAIT_MS = 600;
/** The cover leaves after this long even if the page never finishes. */
export const COVER_LIMIT_MS = 15_000;
const FADE_MS = 220;

/** Tabs Lima unloaded (after keeping their copy). */
const unloaded = new WeakSet();
const log = message => Services.console.logStringMessage(`[lima] instant restore: ${message}`);
const stats = { captured: 0, skipped: 0, shown: 0, lastShowMs: null, lastCaptureMs: null, lastBytes: 0 };

/** Whether a page in this tab may be kept: Remember what you read's rules
 * (ui/recall.sys.mjs pageFeatures: private windows, the vault, throwaway and
 * excluded containers, excluded sites, sign-in, banking and health pages),
 * plus Browsing Rewind's excluded sites. Pure, so node tests it. */
export function mayKeep({ enabled, isPrivate, url = "", container = 0, vault = 0, throwaway = [], excludedContainers = [], excludedSites = [],
  rewindExcluded = [] }) {
  if (!enabled) return false;
  const verdict = pageFeatures({ read: true }, { url, isPrivate, container, vault, throwaway, excludedContainers, excludedSites });
  if (!verdict.read) return false;
  let host = "";
  try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { return false; }
  return !rewindExcluded.some(item => host === item || host.endsWith(`.${item}`));
}

const enabled = () => Services.prefs.getBoolPref(RESTORE_PREF, false);
const rewindExcluded = () => Services.prefs.getStringPref("lima.rewind.thumbnailExclusions", "").split(",")
  .map(item => item.trim().replace(/^www\./, "")).filter(Boolean);

function allowed(win, tab, url) {
  let exclusions = {};
  try { exclusions = lazy.recallExclusions(); } catch {}
  return mayKeep({ enabled: enabled(), isPrivate: lazy.PrivateBrowsingUtils.isWindowPrivate(win), url, container: tab.userContextId ?? 0,
    ...exclusions, rewindExcluded: rewindExcluded() });
}

function keyFor(tab, { create = false } = {}) {
  let key = "";
  try { key = lazy.SessionStore.getCustomTabValue(tab, KEY_VALUE) ?? ""; } catch {}
  if (!key && create) {
    key = `snap-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    lazy.SessionStore.setCustomTabValue(tab, KEY_VALUE, key);
  }
  return key;
}


export const LimaInstantRestore = {
  install(win) {
    if (win.limaInstantRestore || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    win.limaInstantRestore = true;
    const gBrowser = win.gBrowser;
    // Override: before Firefox unloads a tab, keep its copy (a moment at
    // most), then unload as it would have.
    const discard = gBrowser.discardBrowser;
    gBrowser.discardBrowser = function (tab, ...args) {
      const url = tab?.linkedBrowser?.currentURI?.spec ?? "";
      if (!tab || tab.limaCapturing || !tab.linkedPanel || tab.selected || tab.hasAttribute("pending") || !allowed(win, tab, url)) {
        return discard.call(this, tab, ...args);
      }
      tab.limaCapturing = true;
      LimaInstantRestore.capture(win, tab).catch(error => log(error)).finally(() => {
        tab.limaCapturing = false;
        if (!tab.closing && !tab.selected && tab.linkedPanel && !tab.hasAttribute("pending") && discard.call(gBrowser, tab, ...args)) {
          unloaded.add(tab);
        }
      });
      return true;
    };
    // A tab coming back from unloaded: Lima's own unload, a discarded tab, or
    // one still waiting from the last session. Firefox starts reloading it as
    // it's selected, so its state is read here, before Firefox's listener.
    gBrowser.tabContainer.addEventListener("TabSelect", event => {
      const tab = event.target;
      const wasUnloaded = unloaded.has(tab) || tab.hasAttribute("pending") || tab.hasAttribute("discarded");
      unloaded.delete(tab);
      if (wasUnloaded && enabled() && keyFor(tab)) this.cover(win, tab).catch(error => log(error));
    }, true);
    gBrowser.tabContainer.addEventListener("TabClose", event => {
      const key = keyFor(event.target);
      if (key) lazy.LimaBridge.request("snapshots.delete", { key }).catch(() => {});
    });
    lazy.LimaBackground.register("snapshot-prune", signal => this.prune(signal), { daily: true });
  },

  /** Keeps `tab`'s page; resolves when stored (or skipped). */
  async capture(win, tab) {
    const global = tab.linkedBrowser?.browsingContext?.currentWindowGlobal;
    if (!global) return false;
    const started = Date.now();
    const answer = await Promise.race([
      global.getActor("LimaSnapshot").sendQuery("Capture", { maxBytes: MAX_CHARS }).catch(() => null),
      new Promise(resolve => win.setTimeout(() => resolve(null), CAPTURE_WAIT_MS)),
    ]);
    if (!answer?.html || !allowed(win, tab, answer.url)) { stats.skipped++; return false; }
    // Stored after the copy is made; the tab can unload meanwhile.
    const key = keyFor(tab, { create: true });
    lazy.LimaBridge.request("snapshots.put", { key, url: answer.url, html: answer.html })
      .then(() => { stats.captured++; stats.lastBytes = answer.bytes; }, error => log(`store: ${error}`));
    stats.lastCaptureMs = Date.now() - started;
    return true;
  },

  /** Shows `tab`'s copy over it while it loads, then fades it away. */
  async cover(win, tab) {
    const started = Date.now();
    const key = keyFor(tab);
    if (!key) return false;
    const snapshot = await lazy.LimaBridge.request("snapshots.get", { key }).catch(() => null);
    const browser = tab.linkedBrowser;
    if (!snapshot?.html || win.gBrowser.selectedTab !== tab || !browser) return false;
    const stack = browser.parentNode;
    const doc = win.document;
    stack.querySelector(".lima-restore-cover")?.remove();
    const cover = doc.createXULElement("browser");
    cover.className = "lima-restore-cover";
    for (const [name, value] of Object.entries({ type: "content", remote: "true", maychangeremoteness: "true", disablehistory: "true",
      disableglobalhistory: "true", messagemanagergroup: "lima-cover", nodefaultsrc: "true", tooltip: "", context: "" })) cover.setAttribute(name, value);
    stack.append(cover);
    cover.browsingContext.allowJavascript = false;
    const shown = new Promise(resolve => {
      const listener = {
        QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
        onStateChange(_progress, _request, flags) {
          // The copy itself (not the blank page a new browser starts with) has loaded.
          if (flags & Ci.nsIWebProgressListener.STATE_STOP && flags & Ci.nsIWebProgressListener.STATE_IS_WINDOW
              && cover.currentURI?.schemeIs("data")) resolve(Date.now());
        },
      };
      cover.limaListener = listener;
      cover.webProgress?.addProgressListener(listener, Ci.nsIWebProgress.NOTIFY_STATE_WINDOW);
      win.setTimeout(() => resolve(null), 5000);
    });
    cover.loadURI(Services.io.newURI(`data:text/html;charset=utf-8,${encodeURIComponent(snapshot.html)}`), {
      // Firefox blocks top-level data: pages a page opens; Lima opens this one
      // itself. It never inherits Lima's rights: an opaque origin, no script.
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_DISALLOW_INHERIT_PRINCIPAL,
    });
    stats.shown++;
    shown.then(at => { if (at) stats.lastShowMs = at - started; });
    this.fadeWhenLoaded(win, tab, cover, started);
    return true;
  },

  fadeWhenLoaded(win, tab, cover, started) {
    let done = false;
    const remove = () => {
      if (done) return;
      done = true;
      win.gBrowser.removeTabsProgressListener(listener);
      win.gBrowser.tabContainer.removeEventListener("TabSelect", away);
      const reduce = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
      stats.lastLoadedMs = Date.now() - started;
      if (reduce) { cover.remove(); return; }
      cover.style.transition = `opacity ${FADE_MS}ms ease-out`;
      cover.style.opacity = "0";
      win.setTimeout(() => cover.remove(), FADE_MS + 30);
    };
    const listener = {
      onStateChange(browser, progress, _request, flags) {
        if (browser !== tab.linkedBrowser || !progress.isTopLevel) return;
        if (flags & Ci.nsIWebProgressListener.STATE_STOP && flags & Ci.nsIWebProgressListener.STATE_IS_WINDOW) remove();
      },
    };
    const away = () => { if (win.gBrowser.selectedTab !== tab) { done = true; cover.remove(); win.gBrowser.removeTabsProgressListener(listener); } };
    win.gBrowser.addTabsProgressListener(listener);
    win.gBrowser.tabContainer.addEventListener("TabSelect", away);
    win.setTimeout(remove, COVER_LIMIT_MS);
    // A page that loaded before the cover appeared: nothing to wait for.
    win.setTimeout(() => {
      if (!tab.hasAttribute("busy") && !tab.hasAttribute("pending") && !tab.linkedBrowser?.webProgress?.isLoadingDocument) remove();
    }, 400);
  },

  /** Deletes copies of tabs that are no longer open. */
  async prune(signal = null) {
    const keep = [];
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (signal?.aborted) return 0;
      for (const tab of win.gBrowser?.tabs ?? []) { const key = keyFor(tab); if (key) keep.push(key); }
    }
    return lazy.LimaBridge.request("snapshots.prune", { keep });
  },

  status() { return { ...stats }; },
};
