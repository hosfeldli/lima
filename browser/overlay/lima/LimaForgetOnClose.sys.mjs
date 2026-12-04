/* Forget on close, per site: a switch in the site panel. When the last tab
 * on a site you chose closes, Lima clears that site's cookies, site data,
 * caches and history (Gecko's own clear-data service), and Browsing Rewind
 * doesn't keep its pages. For shopping and one-off sign-ins.
 *
 * "Site" is the registrable domain (shop.example.co.uk covers its
 * subdomains), as Gecko's cookies are. A site stays while any tab is on it,
 * in any window, unloaded and in folders included. Private windows keep
 * nothing anyway, so they neither count nor trigger it. Permissions and
 * passwords stay. Nothing is sent anywhere. */
import { forgetSites, lastTabClosed } from "resource://lima-ui/site-info.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const FORGET_PREF = "lima.privacy.forgetOnClose";
const pending = new Map();

/** The registrable site of a web address, or null. */
export function siteOf(url) {
  try {
    const uri = Services.io.newURI(String(url));
    if (!/^https?$/.test(uri.scheme)) return null;
    return Services.eTLD.getSchemelessSite(uri) || null;
  } catch {
    return null;
  }
}

function windows() {
  return [...Services.wm.getEnumerator("navigator:browser")]
    .filter(win => !win.closed && win.gBrowser && !lazy.PrivateBrowsingUtils.isWindowPrivate(win));
}

/** Sites of every tab still open, unloaded ones included. */
function openSites(except) {
  const sites = [];
  for (const win of windows()) {
    for (const tab of win.gBrowser.tabs) {
      if (tab === except || tab.closing) continue;
      const site = siteOf(lazy.tabURL(tab));
      if (site) sites.push(site);
    }
  }
  return sites;
}

const FLAGS = () => Ci.nsIClearDataService.CLEAR_COOKIES_AND_SITE_DATA | Ci.nsIClearDataService.CLEAR_ALL_CACHES |
  Ci.nsIClearDataService.CLEAR_HISTORY;

export const LimaForgetOnClose = {
  sites() { return forgetSites(Services.prefs.getStringPref(FORGET_PREF, "[]")); },

  /** Whether the page at `url` is on a site Lima forgets when closed. */
  forgets(url) {
    const site = siteOf(url);
    return !!site && this.sites().includes(site);
  },

  /** The site panel's switch. */
  set(url, on) {
    const site = siteOf(url);
    if (!site) throw new Error("Only websites can be forgotten.");
    const sites = new Set(this.sites());
    if (on) sites.add(site); else sites.delete(site);
    Services.prefs.setStringPref(FORGET_PREF, JSON.stringify([...sites].sort()));
    return { site, on: sites.has(site) };
  },

  /** Clears everything the site stored, and its history. */
  forget(site) {
    return new Promise(resolve => {
      Services.clearData.deleteDataFromSite(site, {}, true, FLAGS(), { onDataDeleted: () => resolve(site) });
    });
  },

  install(win) {
    if (win.limaForgetOnClose || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    win.limaForgetOnClose = true;
    win.gBrowser.tabContainer.addEventListener("TabClose", event => {
      const tab = event.target;
      const site = siteOf(lazy.tabURL(tab));
      if (!site || !this.sites().includes(site)) return;
      // Clear All and closing a folder close many tabs at once: wait for them.
      lazy.clearTimeout(pending.get(site));
      pending.set(site, lazy.setTimeout(async () => {
        pending.delete(site);
        if (!lastTabClosed(site, openSites(tab))) return;
        try {
          await this.forget(site);
          const front = Services.wm.getMostRecentWindow("navigator:browser");
          if (front && !front.closed) lazy.showToast(front, { title: `Forgot ${site}`, detail: "Cookies and history cleared" });
        } catch (error) {
          Cu.reportError(error);
        }
      }, 600));
    });
  },
};
