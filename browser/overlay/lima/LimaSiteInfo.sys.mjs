/* Search-page cleanup for a site: what cleanup did on a page and the
 * per-site switch. The site panel (LimaSitePanel) shows it ("Lima hid 3 AI
 * answers and 2 ads on this page") with a switch that turns cleanup off for
 * this site. The page itself never shows a badge. Turning it off shows what
 * was hidden at once; turning it back on hides it again, without a reload. */

import { cleanupSummary, withSite } from "resource://lima-ui/site-info.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  OFF_SITES: "resource://lima/actors/LimaSearchCleanChild.sys.mjs",
});

function actorFor(browser) {
  try { return browser.browsingContext?.currentWindowGlobal?.getActor("LimaSearchClean") ?? null; } catch { return null; }
}

/** What cleanup did on the page in `browser`, or null where it doesn't apply. */
export async function cleanupState(browser) {
  const actor = actorFor(browser);
  if (!actor) return null;
  try { return await actor.sendQuery("counts"); } catch { return null; }
}

const ENGINES_PREF = "lima.search.cleanEngines";
let watching = false;

/** Pages read these lists from shared data: Gecko withholds string
 * preferences you've changed from web content, so they'd read as defaults. */
function shareOffSites() {
  Services.ppmm.sharedData.set(lazy.OFF_SITES, Services.prefs.getStringPref(lazy.OFF_SITES, ""));
  if (Services.prefs.prefHasUserValue(ENGINES_PREF)) {
    Services.ppmm.sharedData.set(ENGINES_PREF, Services.prefs.getStringPref(ENGINES_PREF, ""));
  } else {
    Services.ppmm.sharedData.delete(ENGINES_PREF);
  }
  Services.ppmm.sharedData.flush();
  if (!watching) {
    watching = true;
    // Settings → Browsing changes either list; share the new value at once.
    Services.prefs.addObserver(ENGINES_PREF, shareOffSites);
    Services.prefs.addObserver(lazy.OFF_SITES, shareOffSites);
  }
}

/** Turns cleanup off or back on for the site in `browser`, and on its page now. */
export function setCleanup(browser, on) {
  const host = browser.currentURI?.host;
  if (!host) return;
  Services.prefs.setStringPref(lazy.OFF_SITES, withSite(Services.prefs.getStringPref(lazy.OFF_SITES, ""), host, !on));
  shareOffSites();
  actorFor(browser)?.sendAsyncMessage(on ? "on" : "off");
}

export const LimaSiteInfo = {
  install(win) {
    if (win.limaSiteInfo) return;
    win.limaSiteInfo = true;
    shareOffSites();
  },
};
