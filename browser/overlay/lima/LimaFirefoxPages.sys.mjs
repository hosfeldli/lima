/* Firefox's and Zen's pages, made Lima's (Liam, Dec 16 and 17: "too many
 * firefox and zen pages… replace the firefox cannot load page with a Lima
 * version"). Inventory and decisions: docs/architecture/lima-pages.md.
 *
 * - The LimaFirefoxPage actor dresses Firefox's error pages as Lima's "can't
 *   load this page" (plain words, Firefox's own buttons, Details, Console
 *   insights from LimaSiteHealth, Check Connection, a saved copy, Lime Orbit),
 *   and the tab-crashed, session-restore, restart, new-tab and private pages
 *   in Lima's look. Firefox's pages and their behaviour stay underneath.
 * - Firefox View opens Browsing Rewind instead (ui/firefox-pages.sys.mjs).
 * - Firefox's newer error card (`security.certerrors.felt-privacy-v1`) is
 *   kept off by default so the page Lima dresses is the one it was built
 *   for; its choices are the same. */

import { redirectFor } from "resource://lima-ui/firefox-pages.sys.mjs";
import { errorPageOf } from "resource://lima-ui/error-page.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaAppearance: "resource://lima/LimaAppearance.sys.mjs",
  LimaSiteHealth: "resource://lima/LimaSiteHealth.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

export const ACTOR = "LimaFirefoxPage";
export const ENABLED_PREF = "lima.pages.dressFirefox";
const BEST_PREF = "lima.errorPage.orbitBest";
const log = message => Services.console.logStringMessage(`[lima] firefox pages: ${message}`);

export const MATCHES = ["about:neterror?*", "about:certerror?*", "about:blocked?*", "about:httpsonlyerror?*", "about:tabcrashed*",
  "about:sessionrestore*", "about:restartrequired*", "about:welcomeback*", "about:newtab*", "about:home*", "about:privatebrowsing*"];

function online() {
  try {
    if (Services.io.offline) return false;
    const link = Cc["@mozilla.org/network/network-link-service;1"].getService(Ci.nsINetworkLinkService);
    return !link.linkStatusKnown || link.isLinkUp;
  } catch { return true; }
}

function proxyName() {
  const type = Services.prefs.getIntPref("network.proxy.type", 5);
  if (type === 1) {
    const host = Services.prefs.getStringPref("network.proxy.http", "") || Services.prefs.getStringPref("network.proxy.socks", "");
    return host || "set by hand";
  }
  if (type === 2) return "automatic configuration file";
  if (type === 4) return "found on the network";
  return "";
}

export const LimaFirefoxPages = {
  started: false,

  start() {
    if (this.started) return;
    this.started = true;
    // Override: the error page Lima dresses (docs/architecture/browser-overrides.md).
    Services.prefs.getDefaultBranch("").setBoolPref("security.certerrors.felt-privacy-v1", false);
    if (!Services.prefs.getBoolPref(ENABLED_PREF, true)) return;
    ChromeUtils.registerWindowActor(ACTOR, {
      parent: { esModuleURI: "resource://lima/actors/LimaFirefoxPageParent.sys.mjs" },
      child: {
        esModuleURI: "resource://lima/actors/LimaFirefoxPageChild.sys.mjs",
        events: {
          DOMContentLoaded: {}, pagehide: {},
          // Firefox's error scripts say when they've filled the page.
          AboutNetErrorLoad: { wantUntrusted: true }, AboutBlockedLoaded: { wantUntrusted: true },
        },
      },
      matches: MATCHES,
      messageManagerGroups: ["browsers"],
      safeForUntrustedWebProcess: true,
    });
    // The pages follow Lima's theme while they're open.
    try {
      lazy.LimaAppearance.subscribe(theme => {
        for (const win of Services.wm.getEnumerator("navigator:browser")) {
          for (const browser of win.gBrowser?.browsers ?? []) {
            try { browser.browsingContext?.currentWindowGlobal?.getExistingActor?.(ACTOR)?.sendAsyncMessage("theme", { theme }); } catch {}
          }
        }
      });
    } catch (error) { log(`theme: ${error}`); }
  },

  /** A main window: Firefox addresses that have a Lima page open it instead. */
  install(win) {
    if (win.limaFirefoxPages) return;
    win.limaFirefoxPages = true;
    const listener = {
      onLocationChange(browser, webProgress, request, location) {
        if (!webProgress?.isTopLevel) return;
        const target = redirectFor(location?.spec);
        if (!target) return;
        win.setTimeout(() => {
          if (redirectFor(browser.currentURI?.spec) !== target) return;
          browser.fixupAndLoadURIString(target, {
            triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
            loadFlags: Ci.nsIWebNavigation.LOAD_FLAGS_REPLACE_HISTORY,
          });
        }, 0);
      },
    };
    win.gBrowser.addTabsProgressListener(listener);
    win.addEventListener("unload", () => win.gBrowser?.removeTabsProgressListener(listener), { once: true });
  },

  /** What a dressed page may know about its own tab. */
  async factsFor(browser, kind) {
    const win = browser.ownerDocument?.defaultView;
    const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
    const facts = { theme: lazy.LimaAppearance.theme(), private: isPrivate };
    if (!errorPageOf(`about:${kind}?`)) return facts;
    const url = browser.currentURI?.spec ?? "";
    const web = /^https?:/.test(url);
    let host = "";
    try { host = browser.currentURI.host; } catch {}
    const fix = host ? lazy.LimaSiteHealth.fixFor(host) : null;
    facts.url = url;
    facts.web = web;
    facts.online = online();
    facts.failures = lazy.LimaSiteHealth.failuresFor(browser).map(({ time, type, host: site, status, error, protocol, server, via }) =>
      ({ time, type, host: site, status, error, protocol, server, via }));
    facts.settings = {
      online: facts.online, doh: Services.prefs.getIntPref("network.trr.mode", 0), dohExcluded: host ? lazy.LimaSiteHealth.dohExcluded(host) : false,
      proxy: proxyName(), fix: fix ? fix.changes.join(", ") : "", private: isPrivate,
    };
    facts.best = isPrivate ? 0 : Services.prefs.getIntPref(BEST_PREF, 0);
    facts.saved = false;
    if (web && !isPrivate) {
      try {
        const { hasOfflineCopy } = ChromeUtils.importESModule("resource://lima/LimaReading.sys.mjs");
        facts.saved = await hasOfflineCopy(url);
      } catch {}
    }
    return facts;
  },

  /** Opens the tab's saved copy (Read Later keeps one) in its place. */
  async openSavedCopy(browser) {
    const url = browser.currentURI?.spec ?? "";
    const { hasOfflineCopy, offlineURL } = ChromeUtils.importESModule("resource://lima/LimaReading.sys.mjs");
    if (!/^https?:/.test(url) || !(await hasOfflineCopy(url))) return false;
    browser.fixupAndLoadURIString(offlineURL(url), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    return true;
  },
};
