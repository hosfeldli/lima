/* Lima's options for live tabs: the items Zen's live folders (an RSS feed,
 * GitHub pull requests or issues) keep up to date. Zen's own per-folder
 * menu (Live Folder Options) stays as it is; these apply to every live
 * folder, from Settings → Organization → Advanced → Live folders:
 *
 * - how often live folders check for new items (Zen's default is 30 minutes;
 *   setting it changes every live folder, and a folder's own menu can still
 *   change that one);
 * - how many items each shows;
 * - new items light up (the signal light's glow) until you open one;
 * - items you've opened dim, across restarts;
 * - an item you've left unloads after a while (never in a call or playing);
 * - checking pauses while the Mac saves energy, and catches up after.
 *
 * Lima wraps Zen's live-folder manager in place, so Zen keeps adding,
 * removing and remembering the items. ⌘K → Refresh Live Folders checks now. */
import { ITEM_ATTRIBUTE, LIVE_PREFS, READ_ATTRIBUTE, arrivedIds, intervalMs, limitItems, paused, shouldUnload } from "resource://lima/ui/live-tabs.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  callProtection: "resource://lima/LimaCallProtection.sys.mjs",
  LimaPower: "resource://lima/LimaPower.sys.mjs",
  LimaSignal: "resource://lima/LimaSignal.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
});

const MANAGER = "resource:///modules/zen/ZenLiveFoldersManager.sys.mjs";
const PROVIDERS = [["resource:///modules/zen/RssLiveFolder.sys.mjs", "nsRssLiveFolderProvider"],
  ["resource:///modules/zen/GithubLiveFolder.sys.mjs", "nsGithubLiveFolderProvider"]];
const WRAPPED = Symbol("limaLiveTabs");
/** How long a new item glows when you don't open it. */
const GLOW_MS = 6 * 60 * 60_000;
const POWER_TOPIC = "lima-power-changed";

const pref = name => {
  const [key, fallback] = LIVE_PREFS[name];
  return typeof fallback === "boolean" ? Services.prefs.getBoolPref(key, fallback) : Services.prefs.getIntPref(key, fallback);
};
const log = text => Services.console.logStringMessage(`[lima] live tabs: ${text}`);
const isLoaded = tab => !!tab.linkedPanel && !tab.hasAttribute("pending");
export const isLiveTab = tab => !!tab?.hasAttribute?.(ITEM_ATTRIBUTE);

let manager = null;
/** While on, a refresh doesn't light anything (a wider item limit brings
 * back items you've seen). */
let quiet = false;
/** Live folders that skipped a check while paused, to catch up after. */
const skipped = new Set();

function liveManager() {
  if (manager) return manager;
  try { manager = ChromeUtils.importESModule(MANAGER).ZenLiveFoldersManager; } catch { manager = null; }
  return manager;
}

/** Each live folder checks every `minutes` (Settings), restarting its timer. */
function applyInterval(liveFolder, ms = intervalMs(pref("interval"))) {
  if (!liveFolder?.state || liveFolder.state.interval === ms) return false;
  liveFolder.state.interval = ms;
  liveFolder.requestSave?.();
  liveFolder.stop?.();
  liveFolder.start?.();
  return true;
}

function wrapManager(live) {
  if (!live || live[WRAPPED]) return;
  live[WRAPPED] = true;
  const fetched = live.onLiveFolderFetch;
  live.onLiveFolderFetch = function (liveFolder, items) {
    const folder = this.getFolderForLiveFolder?.(liveFolder);
    const shown = folder ? [...folder.tabs].map(tab => tab.getAttribute(ITEM_ATTRIBUTE)).filter(Boolean) : [];
    const kept = limitItems(items, pref("maxItems"));
    const arrived = pref("markNew") && !quiet ? arrivedIds(kept, { shown, dismissed: [...this.dismissedItems ?? []], folderId: liveFolder.id }) : [];
    const result = fetched.call(this, liveFolder, kept);
    // Zen adds the new tabs on the next turn; light them once they're in.
    if (arrived.length && folder) {
      folder.documentGlobal.setTimeout(() => {
        for (const tab of folder.tabs) if (arrived.includes(tab.getAttribute(ITEM_ATTRIBUTE))) markNew(tab);
      }, 50);
    }
    return result;
  };
  const create = live.createFolder;
  live.createFolder = async function (...args) {
    const id = await create.apply(this, args);
    if (typeof id === "string") applyInterval(this.getFolder(id));
    return id;
  };
}

/** Checking costs network and energy: while paused, a check doesn't run
 * (Zen keeps its timer) and the folder catches up when power is back. */
function wrapProviders() {
  for (const [url, name] of PROVIDERS) {
    let Provider;
    try { Provider = ChromeUtils.importESModule(url)[name]; } catch { continue; }
    const proto = Provider?.prototype;
    if (!proto || proto[WRAPPED] || typeof proto.fetchItems !== "function") continue;
    proto[WRAPPED] = true;
    const real = proto.fetchItems;
    proto.fetchItems = function (...args) {
      if (paused({ pauseOnBattery: pref("pauseOnBattery"), saving: lazy.LimaPower.saving() })) {
        skipped.add(this.id);
        // Zen's check catches this, keeps the items and tries again later.
        return Promise.reject(new Error("Live folders pause while the Mac saves energy"));
      }
      skipped.delete(this.id);
      return real.apply(this, args);
    };
  }
}

/** A new item glows until you open it (or for a few hours). */
function markNew(tab) {
  if (!tab?.isConnected || tab.closing || tab.selected) return;
  tab.setAttribute("lima-live-new", "");
  lazy.LimaSignal.glow(tab, { until: () => !tab.isConnected || tab.selected, ms: GLOW_MS });
}

function markRead(tab) {
  tab.removeAttribute("lima-live-new");
  if (tab.hasAttribute(READ_ATTRIBUTE)) return;
  tab.setAttribute(READ_ATTRIBUTE, "");
  try { lazy.SessionStore.setCustomTabValue(tab, READ_ATTRIBUTE, "1"); } catch {}
}

function restoreRead(tab) {
  try { if (lazy.SessionStore.getCustomTabValue(tab, READ_ATTRIBUTE) === "1") tab.setAttribute(READ_ATTRIBUTE, ""); } catch {}
}

/** Every live folder, everywhere. */
function liveFolders() {
  return [...liveManager()?.liveFolders?.values?.() ?? []];
}

const installed = new WeakSet();
let started = false;

export const LimaLiveTabs = {
  /** Once per session: Zen's manager, its providers and the prefs. */
  start() {
    if (started) return;
    started = true;
    const live = liveManager();
    if (!live) return;
    wrapManager(live);
    wrapProviders();
    // Live folders restored from the last session take the setting too.
    live.stateRestored?.promise?.then(() => { for (const folder of liveFolders()) applyInterval(folder); }).catch(() => {});
    Services.prefs.addObserver(LIVE_PREFS.interval[0], () => { for (const folder of liveFolders()) applyInterval(folder); });
    Services.prefs.addObserver(LIVE_PREFS.maxItems[0], () => {
      quiet = true;
      this.refreshAll().finally(() => { quiet = false; });
    });
    Services.obs.addObserver((_subject, _topic, data) => {
      if (data !== "normal" || !skipped.size) return;
      for (const folder of liveFolders()) if (skipped.has(folder.id)) folder.refresh?.().catch?.(() => {});
      skipped.clear();
    }, POWER_TOPIC);
  },

  /** Per window: read marks, dimming and unloading items you've left. */
  install(win) {
    if (installed.has(win)) return;
    installed.add(win);
    try { this.start(); } catch (error) { log(error); }
    const doc = win.document;
    const root = doc.documentElement;
    const dim = () => root.toggleAttribute("lima-live-dim-read", pref("dimRead"));
    dim();
    const observer = () => dim();
    Services.prefs.addObserver(LIVE_PREFS.dimRead[0], observer);
    const container = win.gBrowser?.tabContainer;
    if (!container) return;
    for (const tab of win.gBrowser.tabs) if (isLiveTab(tab)) restoreRead(tab);
    const timers = new WeakMap();
    const leave = tab => {
      win.clearTimeout(timers.get(tab));
      const after = pref("unloadAfter");
      if (!(after > 0)) return;
      const leftAt = Date.now();
      timers.set(tab, win.setTimeout(() => this.unloadIfLeft(win, tab, { leftAt }), after * 60_000));
    };
    container.addEventListener("TabSelect", event => {
      const tab = event.target;
      if (isLiveTab(tab)) { win.clearTimeout(timers.get(tab)); markRead(tab); }
      const previous = event.detail?.previousTab;
      if (isLiveTab(previous)) leave(previous);
    });
    container.addEventListener("SSTabRestoring", event => { if (isLiveTab(event.target)) restoreRead(event.target); });
    win.addEventListener("unload", () => Services.prefs.removeObserver(LIVE_PREFS.dimRead[0], observer), { once: true });
  },

  /** Unloads a live tab you left, unless it's back in use. */
  unloadIfLeft(win, tab, { leftAt, now = Date.now() } = {}) {
    if (!tab?.isConnected || tab.closing || !isLiveTab(tab)) return false;
    const go = shouldUnload({ selected: tab.selected, loaded: isLoaded(tab), playing: tab.hasAttribute("soundplaying"),
      inCall: !!lazy.callProtection(tab), leftAt, now, afterMinutes: pref("unloadAfter") });
    if (!go) return false;
    try { return !!win.gBrowser.discardBrowser(tab); } catch (error) { log(error); return false; }
  },

  /** ⌘K → Refresh Live Folders: every live folder checks now. */
  async refreshAll() {
    const folders = liveFolders();
    await Promise.allSettled(folders.map(folder => folder.refresh?.()));
    return folders.length;
  },

  // For tests.
  liveFolders,
  markNew,
  applyInterval,
};
