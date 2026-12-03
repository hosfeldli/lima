/* ⌥-click previews links in Zen's Glance on search result pages and pages
 * that are mostly lists of links (Settings → Browsing → Advanced, off by
 * default: `lima.glance.linkLists`).
 *
 * Glance opens through Zen's own API (gZenGlanceManager.openGlance). Zen's
 * own Glance key (⇧ by default) keeps working everywhere. Zen gives ⌥-click
 * to "open in split view"; with the setting on, and only on those pages,
 * that click previews instead. Everywhere else, and for a plain click,
 * nothing changes. While the setting is off nothing listens to pages. */

const PREF = "lima.glance.linkLists";
const ACTOR = "LimaGlanceLinks";
const PENDING_MS = 1500;
let observing = false;
let registered = false;

function sync() {
  const on = Services.prefs.getBoolPref(PREF, false);
  if (on && !registered) {
    ChromeUtils.registerWindowActor(ACTOR, {
      parent: { esModuleURI: "resource://lima/actors/LimaGlanceLinksParent.sys.mjs" },
      child: {
        esModuleURI: "resource://lima/actors/LimaGlanceLinksChild.sys.mjs",
        events: { mousedown: { capture: true }, click: { capture: true } },
      },
      matches: ["http://*/*", "https://*/*"],
      messageManagerGroups: ["browsers"],
      safeForUntrustedWebProcess: true,
    });
    registered = true;
  } else if (!on && registered) {
    ChromeUtils.unregisterWindowActor(ACTOR);
    registered = false;
  }
}

const windowOf = browser => browser?.ownerDocument?.defaultView;

export const LimaGlanceLinks = {
  PREF,
  install(win) {
    if (!observing) {
      observing = true;
      Services.prefs.addObserver(PREF, sync);
      sync();
    }
    const splitter = win?.gZenViewSplitter;
    if (!splitter?.splitLink || win.limaGlanceLinks) return;
    win.limaGlanceLinks = true;
    const splitLink = splitter.splitLink;
    // Override: Zen splits on ⌥-click; with the setting on, a link you
    // ⌥-click on a results page or list of links previews in Glance instead.
    splitter.splitLink = function (data, ...rest) {
      const pending = win.limaGlancePending;
      win.limaGlancePending = null;
      if (pending && pending.url === data?.url && Date.now() < pending.until && LimaGlanceLinks.open(pending.browser, data.url, data.triggeringPrincipal)) {
        return undefined;
      }
      return splitLink.call(this, data, ...rest);
    };
  },

  /** From the page, on ⌥-mousedown: Zen's split for this link becomes a preview. */
  prefer(browser, url) {
    const win = windowOf(browser);
    if (win?.limaGlanceLinks) win.limaGlancePending = { browser, url, until: Date.now() + PENDING_MS };
  },

  /** Opens `url` in Glance over the tab showing `browser`. */
  open(browser, url, triggeringPrincipal) {
    const win = windowOf(browser);
    if (!win?.gZenGlanceManager?.openGlance || !/^https?:/i.test(url)) return false;
    // Zen measured where the link was on mousedown, so Glance grows from it.
    win.gZenGlanceManager.openGlance({ url, triggeringPrincipal });
    return true;
  },
};
