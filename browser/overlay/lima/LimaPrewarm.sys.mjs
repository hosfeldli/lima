/* Pre-warm the tab you're most likely to open next (roadmap G6).
 *
 * A moment after you switch tabs, Lima picks the one unloaded tab you'll
 * most likely go to next and opens a connection to its site (DNS, TCP and
 * TLS, through Necko's speculativeConnect), so when you click it the page
 * request goes out at once. Only the connection: no request is sent, no
 * cookie, nothing runs, and a loaded tab needs nothing.
 *
 * Which tab: the ones you used most recently, in the Space you're in, and
 * when "Learn from how I organize" is on, LimaLearning's revisit scores (sites
 * you come back to) break the tie. One connection per switch, and the same
 * rate limit as hovering a link (LimaSpeculative). Containers and private
 * windows connect with their own origin attributes, so a pre-warmed
 * connection is never shared with another container. Off with
 * `lima.network.prewarm` false or Firefox's `network.http.speculative-parallel-limit` 0. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaLearning: "resource://lima/LimaLearning.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  preconnectOrigin: "resource://lima/LimaSpeculative.sys.mjs",
});

export const PREWARM_PREF = "lima.network.prewarm";
/** After a switch, how long Lima waits before choosing (a quick run of switches does nothing). */
export const PREWARM_DELAY_MS = 400;
/** How many recent tabs are considered. */
export const CANDIDATES = 4;

const log = message => Services.console.logStringMessage(`[lima] prewarm: ${message}`);
const counts = { connected: 0, last: null };

/** The tab to pre-warm among `tabs` ({ tab, url, lastAccessed, unloaded,
 * selected, score }): unloaded http(s) tabs other than the selected one, most
 * recent first, a learned revisit score (0–1) counting for up to an hour. */
export function chooseNext(tabs, now = Date.now()) {
  const pool = tabs.filter(entry => entry.unloaded && !entry.selected && /^https?:\/\//i.test(entry.url ?? ""))
    .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0)).slice(0, CANDIDATES);
  if (!pool.length) return null;
  const rank = entry => (entry.lastAccessed ?? 0) + (entry.score ?? 0) * 3_600_000;
  return pool.reduce((best, entry) => (rank(entry) > rank(best) ? entry : best));
}

/** An unloaded tab's address, from the session store. */
function urlOf(tab) {
  try {
    const state = JSON.parse(lazy.SessionStore.getTabState(tab));
    const entry = state.entries?.[(state.index ?? state.entries.length) - 1];
    if (entry?.url) return entry.url;
  } catch {}
  return tab.linkedBrowser?.currentURI?.spec ?? null;
}

const unloaded = tab => !tab.linkedPanel || tab.hasAttribute("pending") || !tab.linkedBrowser?.isConnected
  || tab.linkedBrowser?.getAttribute?.("pending") === "true" || tab.hasAttribute("discarded");

/** Connects to `url`'s site with the tab's origin attributes. */
export function connectFor(win, tab, url) {
  if (Services.prefs.getIntPref("network.http.speculative-parallel-limit", 6) <= 0) return false;
  const origin = lazy.preconnectOrigin(url);
  if (!origin) return false;
  const attributes = { userContextId: tab.userContextId ?? 0,
    privateBrowsingId: lazy.PrivateBrowsingUtils.isWindowPrivate(win) ? 1 : 0 };
  const uri = Services.io.newURI(origin);
  const principal = Services.scriptSecurityManager.createContentPrincipal(uri, attributes);
  const callbacks = win.docShell?.QueryInterface(Ci.nsIInterfaceRequestor) ?? null;
  Services.io.speculativeConnect(uri, principal, callbacks, false);
  counts.connected++;
  counts.last = { at: Date.now(), site: uri.host };
  return true;
}

export const LimaPrewarm = {
  install(win) {
    if (win.limaPrewarm) return;
    win.limaPrewarm = true;
    let timer = 0;
    const onSelect = () => {
      win.clearTimeout(timer);
      if (!Services.prefs.getBoolPref(PREWARM_PREF, true)) return;
      timer = win.setTimeout(() => this.prewarm(win).catch(error => log(error)), PREWARM_DELAY_MS);
    };
    win.gBrowser.tabContainer.addEventListener("TabSelect", onSelect);
    win.addEventListener("unload", () => win.clearTimeout(timer), { once: true });
  },

  /** Chooses and pre-warms one tab; returns the tab, or null. */
  async prewarm(win) {
    if (win.closed) return null;
    const selected = win.gBrowser.selectedTab;
    // The Space you're in: Zen marks tabs of other Spaces hidden.
    const tabs = win.gBrowser.tabs.filter(tab => !tab.hidden && !tab.closing && tab !== selected);
    const entries = tabs.filter(unloaded).map(tab => ({ tab, url: urlOf(tab), lastAccessed: tab.lastAccessed, unloaded: true, selected: false }));
    const recent = entries.filter(entry => /^https?:/i.test(entry.url ?? "")).sort((a, b) => b.lastAccessed - a.lastAccessed).slice(0, CANDIDATES);
    if (!recent.length) return null;
    // Learned revisits, when learning is on (never for private windows).
    const scores = await lazy.LimaLearning.revisitScores(win, recent.map(entry => entry.url)).catch(() => ({}));
    for (const entry of recent) entry.score = Number(scores?.[entry.url] ?? 0) || 0;
    if (win.closed || win.gBrowser.selectedTab !== selected) return null;
    const next = chooseNext(recent);
    if (!next) return null;
    return connectFor(win, next.tab, next.url) ? next.tab : null;
  },

  status() { return { ...counts }; },
};
