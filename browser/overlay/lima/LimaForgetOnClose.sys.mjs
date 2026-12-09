/* Forget on close, per site: a switch in the site panel. When the last tab
 * on a site you chose closes, Lima clears that site's cookies, site data,
 * caches and history (Gecko's own clear-data service), and Browsing Rewind
 * doesn't keep its pages. For shopping and one-off sign-ins.
 *
 * "Site" is the registrable domain (shop.example.co.uk covers its
 * subdomains), as Gecko's cookies are. A site stays while any tab is on it,
 * in any window, unloaded and in folders included. Private windows keep
 * nothing anyway, so they neither count nor trigger it. Permissions and
 * passwords stay. Nothing is sent anywhere.
 *
 * Containers (LimaContainers) are separate: closing a site's last tab in one
 * container clears that container's cookies and site data for it, and the
 * site's history goes once no container has it open. */
import { forgetSites } from "resource://lima-ui/site-info.sys.mjs";
import { forgetPlan, siteKey } from "resource://lima-ui/containers.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  LimaContainerPolicy: "resource://lima/LimaContainerPolicy.sys.mjs",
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

const contextOf = tab => Number(tab.getAttribute("usercontextid")) || 0;

/** Sites of every tab still open, unloaded ones included, as siteKey()s
 * (one per site and container). */
function openSites(except) {
  const sites = [];
  for (const win of windows()) {
    for (const tab of win.gBrowser.tabs) {
      if (tab === except || tab.closing) continue;
      const site = siteOf(lazy.tabURL(tab));
      if (site) sites.push(siteKey(site, contextOf(tab)));
    }
  }
  return sites;
}

const DATA = () => Ci.nsIClearDataService.CLEAR_COOKIES_AND_SITE_DATA | Ci.nsIClearDataService.CLEAR_ALL_CACHES;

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

  /** Clears everything the site stored in one container (0: none), and
   * its history too when `history`. */
  forget(site, { userContextId = 0, history = true } = {}) {
    const clear = (pattern, flags) => new Promise(resolve => {
      Services.clearData.deleteDataFromSite(site, pattern, true, flags, { onDataDeleted: () => resolve(site) });
    });
    return Promise.all([clear({ userContextId }, DATA()), history ? clear({}, Ci.nsIClearDataService.CLEAR_HISTORY) : null]).then(() => site);
  },

  install(win) {
    if (win.limaForgetOnClose || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) return;
    win.limaForgetOnClose = true;
    win.gBrowser.tabContainer.addEventListener("TabClose", event => {
      const tab = event.target;
      const site = siteOf(lazy.tabURL(tab));
      const userContextId = contextOf(tab);
      // A container can forget every site on close (its settings,
      // LimaContainerPolicy): its data there goes, its history stays.
      const wholeSite = !!site && this.sites().includes(site);
      if (!site || (!wholeSite && !lazy.LimaContainerPolicy.forgets(userContextId))) return;
      const key = siteKey(site, userContextId);
      // Clear All and closing a folder close many tabs at once: wait for them.
      lazy.clearTimeout(pending.get(key));
      pending.set(key, lazy.setTimeout(async () => {
        pending.delete(key);
        const plan = forgetPlan(site, userContextId, openSites(tab));
        if (!plan) return;
        if (!wholeSite) plan.history = false;
        try {
          await this.forget(site, plan);
          const front = Services.wm.getMostRecentWindow("navigator:browser");
          if (front && !front.closed) lazy.showToast(front, { title: `Forgot ${site}`,
            detail: plan.history ? "Cookies and history cleared" : "Cookies cleared in this container; still open in another" });
        } catch (error) {
          Cu.reportError(error);
        }
      }, 600));
    });
  },
};
