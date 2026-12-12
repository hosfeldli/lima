/* "Site not working?": a site that won't load in Lima but does in Chrome.
 *
 * Lima differs from Chrome in a few ways that can break a site: the ad
 * blocker, tracking and cookie protection, DNS over HTTPS. This module:
 *
 * - keeps each open tab's recent failures in memory: error answers (4xx and
 *   5xx) and failed requests, by site, with only the `server` and `via`
 *   headers and the protocol. Never addresses, bodies, cookies or
 *   successful loads. They go when the tab closes, and leave the Mac only
 *   in a report you preview and send (Report Issue's "This page");
 * - when a page answers 503, or the same site fails twice, offers a bar on
 *   that tab: Try Again with Fewer Protections. That pauses the ad blocker,
 *   turns tracking and cookie protection off and uses normal DNS, for that
 *   site only, drops its open connections and reloads. If it loads, the
 *   changes are kept (lima.siteFix.sites) and the site panel lists them
 *   with Restore; if it still fails, they're put back at once;
 * - ⌘K: the same, and Restore Protections.
 *
 * HTTP/3 and WebSockets over HTTP/2 can only be turned off for every site
 * in Gecko, so they're reported, not changed; a failing HTTP/3 connection
 * already falls back to HTTP/2 on its own. */

import { KEEP_ENTRIES, KEEP_MS, REPEAT_MS, fixFor, pageLines, readFixes, relaxPlan, shouldOffer, snippet, troubleKind, withDomain } from "resource://lima/ui/site-health.sys.mjs";
import { scrubDetail, siteName } from "resource://lima/ui/report-issue.sys.mjs";
import { knownFixFor, parseSiteFixes, sharePayload } from "resource://lima/ui/site-fixes.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ContentBlockingAllowList: "moz-src:///toolkit/components/antitracking/ContentBlockingAllowList.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaFlags: "resource://lima/LimaFlags.sys.mjs",
  LimaAdBlock: "resource://lima/LimaAdBlock.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const FIX_PREF = "lima.siteFix.sites";
/** The published list of known fixes (site-fixes.json, verified by the runtime). */
export const KNOWN_PREF = "lima.siteFix.known";
/** "yes" once you agreed to share which fix worked; "asked" once Lima asked. */
export const SHARE_PREF = "lima.siteFix.share";
// Sites a known fix was tried on this session, so it's tried once.
const knownTried = new Set();
const DOH_EXCLUDED = "network.trr.excluded-domains";
const BAR = "lima-site-fix";
const log = message => Services.console.logStringMessage(`[lima] site health: ${message}`);

// browser → { failures: [entry], pages: [{ time, status, error }] }
const tabs = new WeakMap();
// What the last try did, per site, for the report (memory only).
const tried = new Map();
// browser → a waiting retry: { host, resolve }
const retrying = new WeakMap();
// The tab Report Issue was opened from.
let target = null;
// browser → how its page's own document answered: status, protocol and a
// few headers that say what serves it (the inspector's Technology). Never
// cookies or addresses; replaced by the next page, gone with the tab.
const documents = new WeakMap();
const DOCUMENT_HEADERS = ["server", "via", "x-powered-by", "x-generator", "alt-svc", "content-type", "cf-ray", "x-served-by", "x-cache",
  "x-fastly-request-id", "x-amz-cf-id", "x-vercel-id", "x-nf-request-id", "x-github-request-id", "fly-request-id", "x-azure-ref",
  "akamai-grn", "x-akamai-transformed", "cdn-requestid", "x-shopid", "x-wix-request-id"];

const TYPES = {
  [Ci.nsIContentPolicy.TYPE_DOCUMENT]: "document",
  [Ci.nsIContentPolicy.TYPE_SUBDOCUMENT]: "frame",
  [Ci.nsIContentPolicy.TYPE_SCRIPT]: "script",
  [Ci.nsIContentPolicy.TYPE_STYLESHEET]: "stylesheet",
  [Ci.nsIContentPolicy.TYPE_XMLHTTPREQUEST]: "fetch",
  [Ci.nsIContentPolicy.TYPE_FETCH]: "fetch",
  [Ci.nsIContentPolicy.TYPE_WEBSOCKET]: "websocket",
  [Ci.nsIContentPolicy.TYPE_IMAGE]: "image",
  [Ci.nsIContentPolicy.TYPE_MEDIA]: "media",
  [Ci.nsIContentPolicy.TYPE_FONT]: "font",
};

// Cancellations that aren't failures: navigating away, the ad blocker or
// tracking protection blocking a request on purpose, a redirect.
const NOT_FAILURES = new Set([Cr.NS_BINDING_ABORTED, Cr.NS_BINDING_REDIRECTED, Cr.NS_BINDING_RETARGETED, Cr.NS_ERROR_ABORT,
  Cr.NS_ERROR_TRACKING_URI, Cr.NS_ERROR_FINGERPRINTING_URI, Cr.NS_ERROR_CRYPTOMINING_URI, Cr.NS_ERROR_SOCIALTRACKING_URI,
  Cr.NS_ERROR_EMAILTRACKING_URI, Cr.NS_ERROR_CONTENT_BLOCKED, Cr.NS_ERROR_PARSED_DATA_CACHED, Cr.NS_ERROR_DOCUMENT_NOT_CACHED]
  .filter(code => code != null));

const ERROR_NAMES = new Map(Object.entries(Cr).map(([name, code]) => [code, name.replace(/^NS_ERROR_/, "").toLowerCase()]));

function header(channel, name) {
  try { return scrubDetail(channel.getResponseHeader(name), 60); } catch { return ""; }
}

function protocolOf(channel) {
  try { return channel.QueryInterface(Ci.nsIHttpChannelInternal).protocolVersion || ""; } catch { return ""; }
}

function tabBrowser(channel) {
  try {
    const context = channel.loadInfo?.browsingContext ?? BrowsingContext.get(channel.loadInfo?.browsingContextID);
    const element = context?.top?.embedderElement;
    return element?.localName === "browser" && element.ownerDocument?.defaultView?.gBrowser ? element : null;
  } catch { return null; }
}

function stateOf(browser) {
  let state = tabs.get(browser);
  if (!state) tabs.set(browser, state = { failures: [], pages: [] });
  return state;
}

function prune(list, now = Date.now(), keep = KEEP_MS, limit = KEEP_ENTRIES) {
  const kept = list.filter(item => now - item.time <= keep);
  return kept.slice(-limit);
}

function record(channel, { status = 0, error = "" }) {
  const browser = tabBrowser(channel);
  if (!browser) return;
  let host = "";
  try { host = siteName(channel.URI.spec); } catch {}
  if (!host) return;
  const type = TYPES[channel.loadInfo?.externalContentPolicyType] ?? "request";
  const now = Date.now();
  const state = stateOf(browser);
  state.failures = prune([...state.failures, { time: now, type, host, status, error,
    protocol: protocolOf(channel), server: status ? header(channel, "server") : "", via: status ? header(channel, "via") : "" }]);
  if (type !== "document") return;
  state.pages = prune([...state.pages, { time: now, host, status, error }], now, REPEAT_MS, 10);
  pageFailed(browser, host, state.pages.filter(item => item.host === host));
}

function noteDocument(channel, status) {
  if (channel.loadInfo?.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT) return;
  const browser = tabBrowser(channel);
  if (!browser) return;
  const headers = {};
  for (const name of DOCUMENT_HEADERS) {
    try { headers[name] = String(channel.getResponseHeader(name)).slice(0, 200); } catch {}
  }
  let statusText = "";
  try { statusText = channel.responseStatusText; } catch {}
  documents.set(browser, { status, statusText, protocol: protocolOf(channel), headers });
}

const observer = {
  observe(subject, topic) {
    let channel;
    try { channel = subject.QueryInterface(Ci.nsIHttpChannel); } catch { return; }
    if (topic === "http-on-examine-response") {
      let status = 0;
      try { status = channel.responseStatus; } catch { return; }
      noteDocument(channel, status);
      if (status >= 400) record(channel, { status });
      return;
    }
    // http-on-stop-request: a request that failed without an answer.
    const code = channel.status;
    if (Components.isSuccessCode(code) || NOT_FAILURES.has(code)) return;
    try { if (channel.responseStatus) return; } catch {} // it answered: counted above
    record(channel, { error: ERROR_NAMES.get(code) ?? `0x${(code >>> 0).toString(16)}` });
  },
};

// MARK: The offer

function hostOf(browser) {
  try { return siteName(browser.currentURI.spec); } catch { return ""; }
}

function fixes() { return readFixes(Services.prefs.getStringPref(FIX_PREF, "")); }

function flag(name) {
  try { return lazy.LimaFlags.enabled(name); } catch { return true; }
}

let known = null;
function knownFixes() {
  if (known) return known;
  try { known = parseSiteFixes(JSON.parse(Services.prefs.getStringPref(KNOWN_PREF, ""))); } catch { known = null; }
  return known;
}

/** With your permission (asked once), the site's name and which fix worked
 * go to Lima's report service. Never from a private window. */
function shareFix(host, changes, win) {
  if (!flag("site-fix-sharing") || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return null;
  const payload = sharePayload(host, changes);
  if (!payload) return null;
  const choice = Services.prefs.getStringPref(SHARE_PREF, "");
  const send = () => lazy.LimaBridge.request("support.shareSiteFix", payload)
    .then(() => log(`shared the fix for ${payload.site}`), error => log(`share: ${error.message ?? error}`));
  if (choice === "yes") { send(); return null; }
  if (choice) return null;
  Services.prefs.setStringPref(SHARE_PREF, "asked");
  return ["Share This Fix", () => { Services.prefs.setStringPref(SHARE_PREF, "yes"); return send(); }];
}

function pageFailed(browser, host, pages) {
  const waiting = retrying.get(browser);
  if (waiting && waiting.host === host) { waiting.resolve({ worked: false, status: pages.at(-1)?.status || pages.at(-1)?.error }); return; }
  if (fixFor(fixes(), host)) { log(`${host}: already has kept changes`); return; }
  // A fix other Lima users found for this site: tried once, by itself, with Undo.
  let published = null;
  try {
    published = flag("known-site-fixes") ? knownFixFor(knownFixes(), host) : null;
    if (published && (knownTried.has(published.host) || lazy.PrivateBrowsingUtils.isWindowPrivate(browser.ownerDocument?.defaultView))) published = null;
  } catch (error) { log(`known fixes: ${error}`); published = null; }
  if (published) {
    knownTried.add(published.host);
    log(`${host}: trying the published fix (${published.changes.join(", ")})`);
    // Once the failed page has finished arriving, so the retry isn't cut short by it.
    lazy.setTimeout(() => {
      LimaSiteHealth.tryFewerProtections(browser, { only: published.changes, known: true }).catch(error => log(`known fix: ${error}`));
    }, 800);
    return;
  }
  if (!shouldOffer(pages)) return;
  offer(browser, host).catch(error => log(`offer: ${error}`));
}

/** The bar on `browser`'s tab. */
async function offer(browser, host) {
  const win = browser.ownerDocument?.defaultView;
  const box = win?.gBrowser?.getNotificationBox(browser);
  if (!box || box.getNotificationWithValue(BAR)) return;
  const bar = await box.appendNotification(BAR, {
    label: `${host} isn't loading. Lima can try again with fewer protections, for this site only.`,
    priority: box.PRIORITY_INFO_MEDIUM,
  }, [{ label: "Try Again with Fewer Protections", callback: () => { LimaSiteHealth.tryFewerProtections(browser).catch(error => log(`retry: ${error}`)); return false; } }]);
  // It survives the error page replacing the one that failed.
  bar.persistence = 1;
}

/** The text on a page that answered with an error (Cloudflare's "Just a
 * moment…", Envoy's "no healthy upstream"), and how it was fetched. */
async function pageFacts(browser) {
  const facts = {};
  try {
    const uri = browser.documentURI?.spec ?? "";
    if (uri.startsWith("about:neterror") || uri.startsWith("about:certerror")) {
      facts.error = new URLSearchParams(uri.slice(uri.indexOf("?") + 1)).get("e") || "error page";
      return facts;
    }
    const answer = await browser.browsingContext?.currentWindowGlobal?.getActor("LimaPage").sendQuery("page:health");
    if (answer) {
      facts.status = answer.status || 0;
      facts.protocol = answer.protocol || "";
      if (facts.status >= 400 && answer.text) facts.text = snippet(scrubDetail(answer.text, 120));
    }
  } catch {}
  return facts;
}

async function blockedByTracking(browser) {
  try {
    const log = JSON.parse(await browser.getContentBlockingLog());
    let count = 0;
    for (const entries of Object.values(log)) for (const [, blocked, repeat] of entries) if (blocked) count += 1 + (repeat || 0);
    return count;
  } catch { return null; }
}

function dohMode() { return Services.prefs.getIntPref("network.trr.mode", 0); }
function dohExcluded(host) {
  const list = Services.prefs.getStringPref(DOH_EXCLUDED, "").toLowerCase().split(",").map(item => item.trim());
  return list.some(item => item && (host === item || host.endsWith(`.${item}`)));
}

function tracking(browser) {
  try { return lazy.ContentBlockingAllowList.canHandle(browser) ? !lazy.ContentBlockingAllowList.includes(browser) : false; } catch { return false; }
}

/** Drops the site's open connections and cached DNS answers, so the next load starts over. */
function freshConnections() {
  try { Services.obs.notifyObservers(null, "net:prune-all-connections"); } catch {}
  try { Services.dns.clearCache(true); } catch {}
}

export const LimaSiteHealth = {
  started: false,

  start() {
    if (this.started) return;
    this.started = true;
    Services.obs.addObserver(observer, "http-on-examine-response");
    Services.obs.addObserver(observer, "http-on-stop-request");
  },

  /** Report Issue opened from a tab: that tab is the page it's about (for
   * ten minutes, while you write the report). */
  noteReportTarget(browser) {
    target = browser && hostOf(browser) ? { ref: Cu.getWeakReference(browser), time: Date.now() } : null;
  },
  reportTarget() {
    const browser = target && Date.now() - target.time < 10 * 60 * 1000 ? target.ref.get() : null;
    return browser?.isConnected ? browser : null;
  },

  /** How the tab's page answered (status, protocol, server headers), or null. */
  documentFor(browser) { return documents.get(browser) ?? null; },

  /** The tab's failures, for tests. */
  failuresFor(browser) { return [...(tabs.get(browser)?.failures ?? [])]; },

  /** What "fewer protections" would change on `browser`'s site now. */
  planFor(browser) {
    const host = hostOf(browser);
    if (!host) return [];
    const mode = dohMode();
    // Ad blocking is uBlock Origin's own: its button turns it off for a site.
    return relaxPlan({ tracking: tracking(browser), doh: (mode === 2 || mode === 3) && !dohExcluded(host) });
  },

  /** Applies the plan for `browser`'s site and reloads; keeps it if the page
   * loads, else puts it all back. Resolves { host, worked, changes }. */
  async tryFewerProtections(browser, { only = null, known: fromList = false } = {}) {
    const host = hostOf(browser);
    if (!host) return null;
    const win = browser.ownerDocument?.defaultView;
    win.gBrowser.getNotificationBox(browser).getNotificationWithValue(BAR)?.close();
    // A known fix changes only what it names (and always starts fresh connections).
    const plan = this.planFor(browser).filter(item => !only || only.includes(item.id) || item.id === "connections");
    const undo = [];
    for (const { id } of plan) {
      try {
        if (id === "tracking") { lazy.ContentBlockingAllowList.add(browser); undo.push(() => lazy.ContentBlockingAllowList.remove(browser)); }
        if (id === "dns") {
          const before = Services.prefs.getStringPref(DOH_EXCLUDED, "");
          Services.prefs.setStringPref(DOH_EXCLUDED, withDomain(before, host, true));
          undo.push(() => Services.prefs.setStringPref(DOH_EXCLUDED, withDomain(Services.prefs.getStringPref(DOH_EXCLUDED, ""), host, false)));
        }
        if (id === "connections") freshConnections();
      } catch (error) { log(`${id}: ${error}`); }
    }
    const changes = plan.map(item => item.id);
    const result = await new Promise(resolve => {
      // It loaded: the site's next page finishes without an error page (an
      // error answer, like another 503, arrives first through pageFailed).
      const listener = {
        QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
        onStateChange(progress, request, flags, status) {
          const { STATE_STOP, STATE_IS_NETWORK } = Ci.nsIWebProgressListener;
          if (!progress.isTopLevel || !(flags & STATE_STOP) || !(flags & STATE_IS_NETWORK)) return;
          lazy.setTimeout(() => {
            const page = browser.documentURI?.spec ?? "";
            if (page.startsWith("about:neterror")) done({ worked: false, status: new URLSearchParams(page.split("?")[1]).get("e") });
            else if (Components.isSuccessCode(status)) done({ worked: true });
          }, 50);
        },
      };
      const timer = lazy.setTimeout(() => done({ worked: false, status: "timed out" }), 30000);
      function done(value) {
        if (retrying.get(browser)?.resolve !== done) return;
        retrying.delete(browser);
        lazy.clearTimeout(timer);
        try { browser.removeProgressListener(listener); } catch {}
        resolve(value);
      }
      retrying.set(browser, { host, resolve: done });
      browser.addProgressListener(listener, Ci.nsIWebProgress.NOTIFY_STATE_NETWORK);
      browser.reloadWithFlags(Ci.nsIWebNavigation.LOAD_FLAGS_BYPASS_CACHE);
    });
    tried.set(host, { time: Date.now(), ...result });
    const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
    if (result.worked) {
      const all = fixes();
      all[host] = { changes, at: Date.now() };
      Services.prefs.setStringPref(FIX_PREF, JSON.stringify(all));
      const share = fromList ? null : shareFix(host, changes, win);
      showToast(win, { title: fromList ? `Lima used the known fix for ${host}` : `${host} loaded with fewer protections`,
        detail: fromList ? "Other Lima users found it loads with fewer protections. Kept for this site only."
          : share ? "Kept for this site only. Share This Fix sends only the site's name and what worked, so Lima can fix it for everyone."
          : "Kept for this site only. Restore them in the site panel.",
        actions: share ? [share] : [], undo: () => this.restore(host, browser, undo) });
    } else {
      for (const step of undo.reverse()) { try { await step(); } catch (error) { log(`undo: ${error}`); } }
      showToast(win, { title: "That didn't help", detail: `Lima put its protections back on ${host}. Report Issue includes what it tried.`,
        actions: [["Report Issue…", () => ChromeUtils.importESModule("resource://lima/LimaOps.sys.mjs").LimaOps.openReportIssue(win)]] });
    }
    log(`${host}: ${result.worked ? "kept" : "put back"} (${changes.join(", ")})`);
    return { host, changes, ...result };
  },

  /** The runtime's verified site-fixes.json (or null). Kept for the next launch. */
  setKnownFixes(value) {
    const parsed = parseSiteFixes(value);
    if (!parsed || (knownFixes() && parsed.serial < knownFixes().serial)) return false;
    known = parsed;
    Services.prefs.setStringPref(KNOWN_PREF, JSON.stringify(value));
    return true;
  },

  /** The published fix for `host`, or null. */
  knownFixFor(host) { return knownFixFor(knownFixes(), host); },

  /** The site's kept changes, or null. */
  fixFor(host) { return fixFor(fixes(), host); },

  /** Check Connection's fix: your network's DNS instead of DNS over HTTPS
   * for `host`, kept like a site fix (listed in the site panel with
   * Restore). Returns the undo. */
  useNetworkDns(host) {
    const before = Services.prefs.getStringPref(DOH_EXCLUDED, "");
    Services.prefs.setStringPref(DOH_EXCLUDED, withDomain(before, host, true));
    const all = fixes();
    const previous = all[host] ?? null;
    all[host] = { changes: [...new Set([...(previous?.changes ?? []), "dns"])], at: Date.now() };
    Services.prefs.setStringPref(FIX_PREF, JSON.stringify(all));
    freshConnections();
    return () => {
      Services.prefs.setStringPref(DOH_EXCLUDED, withDomain(Services.prefs.getStringPref(DOH_EXCLUDED, ""), host, false));
      const now = fixes();
      if (previous) now[host] = previous; else delete now[host];
      if (Object.keys(now).length) Services.prefs.setStringPref(FIX_PREF, JSON.stringify(now));
      else Services.prefs.clearUserPref(FIX_PREF);
      freshConnections();
    };
  },

  /** Whether `host` is left out of DNS over HTTPS. */
  dohExcluded(host) { return dohExcluded(String(host ?? "").toLowerCase()); },

  /** Puts a site's protections back (the site panel's Restore, Undo). */
  async restore(host, browser = null, steps = null) {
    const all = fixes();
    const fix = fixFor(all, host);
    if (!fix) return false;
    delete all[fix.host];
    if (Object.keys(all).length) Services.prefs.setStringPref(FIX_PREF, JSON.stringify(all));
    else Services.prefs.clearUserPref(FIX_PREF);
    if (steps) { for (const step of [...steps].reverse()) await step(); }
    else {
      if (fix.changes.includes("dns")) Services.prefs.setStringPref(DOH_EXCLUDED, withDomain(Services.prefs.getStringPref(DOH_EXCLUDED, ""), fix.host, false));
      if (fix.changes.includes("tracking") && browser) { try { lazy.ContentBlockingAllowList.remove(browser); } catch {} }
    }
    tried.delete(fix.host);
    browser?.reload();
    return true;
  },

  /** Report Issue's "This page" part for `browser`: { site, lines } or null
   * for a page that isn't a website. */
  async reportFor(browser) {
    const site = hostOf(browser);
    if (!site) return null;
    const win = browser.ownerDocument?.defaultView;
    const ads = lazy.LimaAdBlock.siteState(win, browser);
    const page = await pageFacts(browser);
    let allowed = false;
    try { allowed = lazy.ContentBlockingAllowList.includes(browser); } catch {}
    const lines = pageLines({
      site, page,
      // Every failure in the tab: a site's API or CDN host fails as often as the page.
      failures: tabs.get(browser)?.failures ?? [],
      settings: {
        adblock: ads?.applies ? { on: true, allowed: ads.off, count: ads.countText ?? ads.count } : { on: false },
        doh: dohMode(), dohExcluded: dohExcluded(site),
        cookies: Services.prefs.getIntPref("network.cookie.cookieBehavior", 5), trackingAllowed: allowed,
        http3: Services.prefs.getBoolPref("network.http.http3.enable", true),
        h2WebSockets: Services.prefs.getBoolPref("network.http.http2.websockets", true),
        blockedTracking: await blockedByTracking(browser),
        container: (browser.getAttribute("usercontextid") | 0) > 0 ? "yes" : "",
        private: lazy.PrivateBrowsingUtils.isWindowPrivate(win),
      },
      fix: fixFor(fixes(), site), tried: tried.get(site) ?? null,
    });
    return { site, lines };
  },

  /** ⌘K. */
  commands() {
    const browserOf = ctx => ctx?.win?.gBrowser?.selectedBrowser ?? null;
    return [
      { id: "site-fewer-protections", title: "Try Again with Fewer Protections", icon: "redo", group: "Window", order: 8.5, contexts: ["page"],
        description: "For a site that won't load: pause the ad blocker, tracking protection and DNS over HTTPS for this site, and reload",
        aliases: ["site not working", "site broken", "page won't load", "503", "fix site", "disable protections"],
        available: ctx => { const browser = browserOf(ctx); return !!browser && !!hostOf(browser) && !fixFor(fixes(), hostOf(browser)); },
        run: async ctx => {
          const result = await this.tryFewerProtections(browserOf(ctx));
          return result ? undefined : { notice: "That works on web pages." };
        } },
      { id: "site-restore-protections", title: "Restore Protections on This Site", icon: "lock", group: "Window", order: 8.6, contexts: ["page"],
        description: "Turn the ad blocker, tracking protection and DNS over HTTPS back on for this site",
        aliases: ["protections", "site fix", "undo fewer protections"],
        available: ctx => { const browser = browserOf(ctx); return !!browser && !!fixFor(fixes(), hostOf(browser)); },
        run: async ctx => {
          const browser = browserOf(ctx);
          const host = hostOf(browser);
          await this.restore(host, browser);
          return { notice: `Protections are back on ${host}` };
        } },
    ];
  },
};
