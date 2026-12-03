/* ⌥-click previews links in Zen's Glance on search result pages and pages
 * that are mostly lists of links (Settings → Browsing → Advanced, off by
 * default: `lima.glance.linkLists`).
 *
 * It only adds to Zen: Glance opens through Zen's own API
 * (gZenGlanceManager.openGlance), Zen's own activation key keeps working
 * everywhere, and when Zen's key is already ⌥ Zen handles the click itself.
 * A plain click, and ⌥-click anywhere else, behave as before. While the
 * setting is off nothing listens to pages at all. */

const PREF = "lima.glance.linkLists";
const ACTOR = "LimaGlanceLinks";
let installed = false;
let registered = false;

function sync() {
  const on = Services.prefs.getBoolPref(PREF, false);
  if (on && !registered) {
    ChromeUtils.registerWindowActor(ACTOR, {
      parent: { esModuleURI: "resource://lima/actors/LimaGlanceLinksParent.sys.mjs" },
      child: { esModuleURI: "resource://lima/actors/LimaGlanceLinksChild.sys.mjs", events: { click: { capture: true } } },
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

export const LimaGlanceLinks = {
  PREF,
  install() {
    if (installed) return;
    installed = true;
    Services.prefs.addObserver(PREF, sync);
    sync();
  },

  /** From the page: open `url` in Glance over the tab showing `browser`. */
  open(browser, url, triggeringPrincipal) {
    const win = browser?.ownerDocument?.defaultView;
    if (!win?.gZenGlanceManager?.openGlance || !/^https?:/i.test(url)) return false;
    // Zen measured where the link was on mousedown, so Glance grows from it.
    win.gZenGlanceManager.openGlance({ url, triggeringPrincipal });
    return true;
  },
};
