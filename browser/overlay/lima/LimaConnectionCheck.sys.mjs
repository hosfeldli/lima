/* Check Connection (⌘K, and the site panel): DNS from your Mac's resolver
 * and from Lima's encrypted DNS, company DNS search domains, the
 * certificate (and what certificate memory knows), the HTTP version, a
 * proxy (nsIProtocolProxyService) or VPN (a tunnel interface, asked of
 * lima-host), uBlock Origin and tracking protection for this site, and the
 * container. ui/connection-check.sys.mjs turns it into sentences. Nothing
 * leaves the Mac except the two DNS lookups the check makes. */

import { connectionLines, summary } from "resource://lima/ui/connection-check.sys.mjs";
import { certificateOf, LimaCertMemory } from "resource://lima/LimaCertMemory.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ContentBlockingAllowList: "moz-src:///toolkit/components/antitracking/ContentBlockingAllowList.sys.mjs",
  ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  LimaAdBlock: "resource://lima/LimaAdBlock.sys.mjs",
  LimaSiteHealth: "resource://lima/LimaSiteHealth.sys.mjs",
  NetUtil: "resource://gre/modules/NetUtil.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const TRR_ONLY = 3 << 11; // nsIRequest::TRR_ONLY_MODE in the resolve flags' TRR mode bits

/** One lookup: { ok, addresses }. `encrypted` asks Lima's DNS over HTTPS only; otherwise the Mac's resolver. */
export function resolve(host, { encrypted = false, originAttributes = {} } = {}) {
  const flags = Ci.nsIDNSService.RESOLVE_BYPASS_CACHE | (encrypted ? TRR_ONLY : Ci.nsIDNSService.RESOLVE_TRR_DISABLED_MODE);
  return new Promise(done => {
    const timer = lazy.setTimeout(() => done({ ok: false, addresses: [], error: "timed out" }), 8000);
    const listener = {
      QueryInterface: ChromeUtils.generateQI(["nsIDNSListener"]),
      onLookupComplete(request, record, status) {
        lazy.clearTimeout(timer);
        if (!Components.isSuccessCode(status) || !record) return done({ ok: false, addresses: [] });
        const addresses = [];
        try {
          const addr = record.QueryInterface(Ci.nsIDNSAddrRecord);
          while (addr.hasMore() && addresses.length < 16) addresses.push(addr.getNextAddrAsString());
        } catch {}
        done({ ok: addresses.length > 0, addresses });
      },
    };
    try {
      Services.dns.asyncResolve(host, Ci.nsIDNSService.RESOLVE_TYPE_DEFAULT, flags, null, listener, Services.tm.mainThread, originAttributes);
    } catch (error) { lazy.clearTimeout(timer); done({ ok: false, addresses: [], error: String(error) }); }
  });
}

/** The proxy Lima would use for `url`: { type, host }. */
export function proxyFor(url) {
  return new Promise(done => {
    try {
      const channel = lazy.NetUtil.newChannel({ uri: url, loadUsingSystemPrincipal: true });
      const pps = Cc["@mozilla.org/network/protocol-proxy-service;1"].getService(Ci.nsIProtocolProxyService);
      pps.asyncResolve(channel, 0, {
        QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyCallback"]),
        onProxyAvailable(request, aChannel, info) {
          done(info && info.type !== "direct" ? { type: info.type, host: info.host ? `${info.host}:${info.port}` : "" } : { type: "direct" });
        },
      });
    } catch { done({ type: "direct" }); }
  });
}

async function vpn() {
  try {
    const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
    return await LimaBridge.request("network.vpn");
  } catch { return { detected: false, interfaces: [] }; }
}

function dnsSuffixes() {
  try { return Cc["@mozilla.org/network/network-link-service;1"].getService(Ci.nsINetworkLinkService).dnsSuffixList ?? []; } catch { return []; }
}

async function blockedTrackers(browser) {
  try {
    const log = JSON.parse(await browser.getContentBlockingLog());
    let count = 0;
    for (const entries of Object.values(log)) for (const [, blocked, repeat] of entries) if (blocked) count += 1 + (repeat || 0);
    return count;
  } catch { return null; }
}

function containerName(id) {
  try { return lazy.ContextualIdentityService.getPublicIdentityFromId(id)?.name || lazy.ContextualIdentityService.getUserContextLabel(id) || ""; } catch { return ""; }
}

async function protocolOf(browser) {
  try { return (await browser.browsingContext?.currentWindowGlobal?.getActor("LimaPage").sendQuery("page:health"))?.protocol ?? ""; } catch { return ""; }
}

/** Everything the check knows about the page in `browser`. */
export async function gather(browser) {
  const win = browser.ownerDocument.defaultView;
  const uri = browser.currentURI;
  const host = uri?.host ?? "";
  const userContextId = browser.getAttribute("usercontextid") | 0;
  const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
  const originAttributes = { userContextId, privateBrowsingId: isPrivate ? 1 : 0 };
  const mode = Services.prefs.getIntPref("network.trr.mode", 0);
  const encrypted = mode === 2 || mode === 3;
  const suffixes = dnsSuffixes();
  const [system, doh, proxy, tunnel, protocol, blocked] = await Promise.all([
    resolve(host, { originAttributes }),
    encrypted ? resolve(host, { encrypted: true, originAttributes }) : Promise.resolve(null),
    proxyFor(uri.spec), vpn(), protocolOf(browser), blockedTrackers(browser),
  ]);
  const company = suffixes.some(suffix => suffix && host.endsWith(suffix.replace(/^\./, ""))) || (system.addresses ?? []).some(address => /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|f[cd])/i.test(address));
  const secure = uri.schemeIs("https");
  let cert = null;
  if (secure) {
    const current = certificateOf(browser.securityUI?.secInfo);
    if (current) cert = { ...current, change: LimaCertMemory.pendingFor(host)?.change ?? null };
  }
  const ads = lazy.LimaAdBlock.siteState(win, browser);
  let trackingOff = false;
  try { trackingOff = lazy.ContentBlockingAllowList.includes(browser); } catch {}
  return {
    host, secure, cert, protocol, proxy, vpn: tunnel, private: isPrivate,
    dns: { mode, excluded: lazy.LimaSiteHealth.dohExcluded(host), system, doh: doh ?? {}, company },
    adblock: { installed: ads.applies || !!WebExtensionPolicy.getByID("uBlock0@raymondhill.net"), active: !!ads.applies, off: !!ads.off, count: ads.count },
    tracking: { on: Services.prefs.getBoolPref("privacy.trackingprotection.enabled", false), allowed: trackingOff, blocked },
    contained: userContextId > 0,
    container: userContextId ? containerName(userContextId) : "",
  };
}

export const LimaConnectionCheck = {
  gather,

  /** { host, lines, summary } for the page in `browser`, or null for a page that isn't a website. */
  async check(browser) {
    if (!/^https?$/.test(browser?.currentURI?.scheme ?? "")) return null;
    const facts = await gather(browser);
    const lines = connectionLines(facts);
    return { host: facts.host, lines, summary: summary(lines), facts };
  },

  /** A line's fix, with Undo. */
  async applyFix(win, host, fix) {
    if (fix !== "exclude") return null;
    const undo = lazy.LimaSiteHealth.useNetworkDns(host);
    const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
    showToast(win, { title: `${host} uses your network's DNS now`, detail: "Lima's encrypted DNS still handles every other site. Restore it in the site panel.", undo });
    win.gBrowser.selectedBrowser.reload();
    return undo;
  },
};
