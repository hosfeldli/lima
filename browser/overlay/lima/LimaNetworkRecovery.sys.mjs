/* Back on the network after a Wi-Fi change, a VPN or sleep (roadmap G5).
 *
 * When macOS says the network changed (`network:link-status-changed`: a new
 * Wi-Fi, a VPN coming up or down), Lima comes back online
 * (`network:offline-status-changed`), or the Mac wakes (`wake_notification`),
 * Lima waits a moment for the new network to settle and then:
 *   - drops connections kept from the old network (`net:prune-all-connections`:
 *     idle ones close, busy ones aren't reused) and forgets the DNS answers it
 *     cached there, so the next request goes out fresh instead of hanging on
 *     a dead socket;
 *   - reloads each tab that shows a network error page (no connection,
 *     address not found, timed out, reset, offline), the tab in front first,
 *     the rest a moment apart. A page that was the answer to a form (POST)
 *     is never sent again, and certificate or blocked-site pages stay.
 * Private windows are retried too: nothing is recorded. Turned off with
 * `lima.network.recover` false. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const RECOVER_PREF = "lima.network.recover";
/** How long the new network gets to settle before Lima acts. */
export const SETTLE_MS = 1500;
/** Between reloading one error tab and the next. */
export const STAGGER_MS = 250;
/** Error pages that mean "the network wasn't there", worth a retry. */
export const NETWORK_ERRORS = new Set(["dnsNotFound", "netOffline", "connectionFailure", "netTimeout", "netReset",
  "netInterrupt", "proxyConnectFailure", "proxyResolveFailure", "networkProtocolError"]);
const TOPICS = ["network:link-status-changed", "network:offline-status-changed", "wake_notification"];

const log = message => Services.console.logStringMessage(`[lima] network recovery: ${message}`);

/** The error code of an about:neterror address ("connectionFailure"), or null. */
export function netErrorCode(documentURI) {
  if (typeof documentURI !== "string" || !documentURI.startsWith("about:neterror")) return null;
  const match = /[?&]e=([^&]+)/.exec(documentURI);
  return match ? decodeURIComponent(match[1]) : null;
}

/** Whether a change notification means the network may now work again. */
export function worthRecovering(topic, data) {
  if (topic === "wake_notification") return true;
  if (topic === "network:offline-status-changed") return data === "online";
  if (topic === "network:link-status-changed") return data === "up" || data === "changed";
  return false;
}

/** Tabs to reload, the selected one first: those on a network error page
 * whose load wasn't a form submission. `tabs` are { tab, code, post, selected }. */
export function retryOrder(tabs) {
  return tabs.filter(entry => entry.code && NETWORK_ERRORS.has(entry.code) && !entry.post)
    .sort((a, b) => Number(b.selected) - Number(a.selected)).map(entry => entry.tab);
}

function hasPostData(browser) {
  try {
    const history = browser.browsingContext?.sessionHistory;
    if (!history || history.index < 0) return false;
    return !!history.getEntryAtIndex(history.index)?.hasPostData;
  } catch {
    return false;
  }
}

let timer = null;
const state = { recoveries: 0, retried: 0, last: null };

export const LimaNetworkRecovery = {
  start() {
    if (this.started) return;
    this.started = true;
    for (const topic of TOPICS) Services.obs.addObserver(this, topic);
  },

  observe(_subject, topic, data) {
    if (!Services.prefs.getBoolPref(RECOVER_PREF, true) || !worthRecovering(topic, data)) return;
    lazy.clearTimeout(timer);
    timer = lazy.setTimeout(() => this.recover(topic).catch(error => log(error)), SETTLE_MS);
  },

  /** Drops stale connections and retries tabs showing a network error. */
  async recover(reason = "") {
    if (Services.io.offline) return 0;
    state.recoveries++;
    // Idle connections close; busy ones finish but aren't reused.
    Services.obs.notifyObservers(null, "net:prune-all-connections");
    try { Services.dns.clearCache(false); } catch (error) { log(`dns: ${error}`); }
    const entries = [];
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win.closed || !win.gBrowser) continue;
      for (const tab of win.gBrowser.tabs) {
        const browser = tab.linkedBrowser;
        if (!browser || !tab.linkedPanel) continue;
        const code = netErrorCode(browser.documentURI?.spec);
        if (code) entries.push({ tab, code, post: hasPostData(browser), selected: win.gBrowser.selectedTab === tab && Services.focus.activeWindow === win });
      }
    }
    const order = retryOrder(entries);
    for (const [index, tab] of order.entries()) {
      if (index) await new Promise(resolve => lazy.setTimeout(resolve, STAGGER_MS));
      if (!tab.linkedBrowser || !netErrorCode(tab.linkedBrowser.documentURI?.spec)) continue;
      tab.linkedBrowser.reload();
      state.retried++;
    }
    state.last = { at: Date.now(), reason, tabs: order.length };
    if (order.length) log(`${reason}: retried ${order.length} tab${order.length === 1 ? "" : "s"}`);
    return order.length;
  },

  status() { return { ...state }; },
};
