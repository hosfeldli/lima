/* Preload the page you're about to open (roadmap G9).
 *
 * The one navigation Lima is most sure of (a link on this site the pointer
 * has rested on for 300 ms) is loaded ahead in a hidden page with scripts
 * off: its HTML, styles, images and fonts arrive and land in the cache, and
 * its connections are open. When you click, the page comes from there
 * instead of the network. Only one at a time, a newer one replaces it, and
 * it's thrown away after 60 seconds or once its process uses more than
 * 150 MB.
 *
 * Firefox can't hand a page loaded elsewhere to a tab without losing the
 * tab's Back history, so the tab still loads the page itself, from what the
 * preload left in the cache; nothing about Back, history or the page changes.
 *
 * Never: on battery or in Low Power Mode, in private windows or containers,
 * to another site, for anything but a plain link (GET), or for addresses that
 * look like they do something (sign out, delete, cart, checkout, buy, pay,
 * unsubscribe, vote, follow, confirm…, or carry a token). Scripts never run
 * in it, so it can't act on the page. Off with `lima.network.prerender`. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaPower: "resource://lima/LimaPower.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

export const PRERENDER_PREF = "lima.network.prerender";
export const DWELL_MS = 300;
export const DISCARD_AFTER_MS = 60_000;
export const MEMORY_CAP_BYTES = 150 * 1024 * 1024;
const SIDE_EFFECTS = /(^|[/_.=?&-])(log-?out|sign-?out|log-?off|delete|remove|destroy|unsubscribe|cart|basket|checkout|purchase|buy|order|pay(ment)?|confirm|cancel|vote|like|follow|subscribe|add-?to|share|download|print|reset|revoke|approve|reject|archive|trash|send|post|submit|action|do)([/_.=?&-]|$)/i;
const SECRET_PARAMS = /(^|[?&#])(token|access_token|id_token|auth|code|otp|session|sid|key|apikey|signature|sig|nonce|state|magic)=/i;

const log = message => Services.console.logStringMessage(`[lima] prerender: ${message}`);
const stats = { started: 0, used: 0, discarded: 0, refused: 0, last: null };

/** Whether `target` may be preloaded from a page at `from`. `site` gives a
 * URL's registrable domain. Pure, so node tests it. */
export function mayPrerender({ target, from, site, onBattery = false, lowPower = false, isPrivate = false, userContextId = 0, enabled = true }) {
  if (!enabled || onBattery || lowPower || isPrivate || userContextId) return false;
  let to, here;
  try { to = new URL(target); here = new URL(from); } catch { return false; }
  if (!/^https?:$/.test(to.protocol) || to.protocol !== here.protocol) return false;
  if (to.username || to.password) return false;
  if (site(to.href) !== site(here.href)) return false;
  if (to.href.split("#")[0] === here.href.split("#")[0]) return false;
  let path = to.pathname + to.search;
  try { path = decodeURIComponent(path); } catch {}
  if (SIDE_EFFECTS.test(path) || SECRET_PARAMS.test(to.search + to.hash)) return false;
  return true;
}

const siteOf = url => {
  try { return Services.eTLD.getBaseDomain(Services.io.newURI(url)); } catch {
    try { return new URL(url).hostname; } catch { return ""; }
  }
};

export const LimaPrerender = {
  install(win) {
    const status = win.XULBrowserWindow;
    if (!status?.setOverLink || win.limaPrerender || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    win.limaPrerender = { browser: null, url: "", timer: 0, discardTimer: 0 };
    const original = status.setOverLink;
    let pending = "";
    let dwell = 0;
    // Override: Firefox shows the link under the pointer; Lima also preloads
    // it once the pointer has rested there. The status text is Firefox's.
    status.setOverLink = function (url, ...rest) {
      if (url !== pending) {
        win.clearTimeout(dwell);
        pending = url && /^https?:/i.test(url) ? url : "";
        if (pending) dwell = win.setTimeout(() => LimaPrerender.consider(win, pending), DWELL_MS);
      }
      return original.call(this, url, ...rest);
    };
    // The tab reached the preloaded page: its work is done.
    win.gBrowser.addTabsProgressListener({
      onLocationChange(browser, progress, _request, location) {
        const state = win.limaPrerender;
        if (!progress.isTopLevel || !state?.url || browser !== win.gBrowser.selectedBrowser) return;
        if (location.spec.split("#")[0] === state.url.split("#")[0]) {
          stats.used++;
          LimaPrerender.discard(win, "used");
        }
      },
    });
    win.addEventListener("unload", () => { win.clearTimeout(dwell); this.discard(win, "window closed"); }, { once: true });
  },

  /** Preloads `url` if it's safe and worth it. */
  consider(win, url) {
    const state = win.limaPrerender;
    if (!state || win.closed || state.url === url) return false;
    const tab = win.gBrowser.selectedTab;
    const from = win.gBrowser.selectedBrowser.currentURI?.spec ?? "";
    const power = lazy.LimaPower.state();
    const ok = mayPrerender({ target: url, from, site: siteOf, onBattery: power.onBattery, lowPower: power.lowPower,
      isPrivate: lazy.PrivateBrowsingUtils.isWindowPrivate(win), userContextId: tab.userContextId ?? 0,
      enabled: Services.prefs.getBoolPref(PRERENDER_PREF, true) });
    if (!ok) { stats.refused++; return false; }
    return this.start(win, url);
  },

  start(win, url) {
    const state = win.limaPrerender;
    this.discard(win, "replaced");
    const doc = win.document;
    let holder = doc.getElementById("lima-prerender");
    if (!holder) {
      holder = doc.createXULElement("box");
      holder.id = "lima-prerender";
      // Laid out off screen at a window's size, never shown or painted.
      holder.setAttribute("style", "position: fixed; left: -20000px; top: 0; width: 1200px; height: 800px; pointer-events: none;");
      holder.setAttribute("aria-hidden", "true");
      doc.documentElement.append(holder);
    }
    const browser = doc.createXULElement("browser");
    for (const [name, value] of Object.entries({ type: "content", remote: "true", maychangeremoteness: "true", disablehistory: "true",
      disableglobalhistory: "true", messagemanagergroup: "lima-prerender", nodefaultsrc: "true", flex: "1" })) browser.setAttribute(name, value);
    holder.append(browser);
    browser.browsingContext.allowJavascript = false;
    browser.docShellIsActive = false;
    try { browser.mute(); } catch {}
    browser.loadURI(Services.io.newURI(url), {
      triggeringPrincipal: Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(url), {}),
    });
    Object.assign(state, { browser, url, startedAt: Date.now() });
    stats.started++;
    stats.last = { at: Date.now(), site: siteOf(url) };
    const keep = Services.prefs.getIntPref(`${PRERENDER_PREF}.keepSeconds`, DISCARD_AFTER_MS / 1000) * 1000;
    state.discardTimer = win.setTimeout(() => this.discard(win, "expired"), Math.min(DISCARD_AFTER_MS, keep));
    // Memory cap: checked once it has had time to load.
    state.memoryTimer = win.setTimeout(() => this.checkMemory(win).catch(() => {}), 5000);
    return true;
  },

  async checkMemory(win) {
    const browser = win.limaPrerender?.browser;
    const pid = browser?.frameLoader?.remoteTab?.osPid;
    if (!pid) return;
    const info = await ChromeUtils.requestProcInfo();
    const child = info.children.find(entry => entry.pid === pid);
    // The process may hold other pages of the site; only the cap matters.
    if (child && child.memory > MEMORY_CAP_BYTES && win.limaPrerender?.browser === browser) this.discard(win, "memory");
  },

  discard(win, reason = "") {
    const state = win.limaPrerender;
    if (!state?.browser) return;
    win.clearTimeout(state.discardTimer);
    win.clearTimeout(state.memoryTimer);
    try { state.browser.remove(); } catch {}
    if (reason !== "used") stats.discarded++;
    stats.lastReason = reason;
    Object.assign(state, { browser: null, url: "" });
  },

  /** The URL being preloaded in `win`, for tests. */
  current(win) { return win.limaPrerender?.url ?? ""; },

  status() { return { ...stats }; },
};
