/* Lima's line in Zen's site panel (the site controls at the end of the
 * address field). When search-page cleanup hid something on the page, a
 * quiet accent tick says what ("Lima hid 3 AI answers and 2 ads on this
 * page") with a switch that turns cleanup off for this site. The page
 * itself never shows a badge. Turning it off shows what was hidden at once;
 * turning it back on hides it again, without a reload. */

import { cleanupSummary, withSite } from "resource://lima-ui/site-info.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  OFF_SITES: "resource://lima/actors/LimaSearchCleanChild.sys.mjs",
});

const PANEL = "zen-unified-site-data-panel";
const HTML = "http://www.w3.org/1999/xhtml";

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

function section(doc) {
  let node = doc.getElementById("lima-site-cleanup");
  if (node) return node;
  node = doc.createXULElement("vbox");
  node.id = "lima-site-cleanup";
  node.className = "zen-site-data-section";
  const row = doc.createXULElement("hbox");
  row.setAttribute("align", "center");
  row.className = "lima-site-cleanup-row";
  const tick = doc.createXULElement("image");
  tick.className = "lima-site-cleanup-tick";
  const text = doc.createXULElement("vbox");
  text.setAttribute("flex", "1");
  const label = doc.createXULElement("label");
  label.className = "lima-site-cleanup-label";
  const detail = doc.createXULElement("label");
  detail.className = "lima-site-cleanup-detail";
  text.append(label, detail);
  const toggle = doc.createElementNS(HTML, "moz-toggle");
  toggle.className = "lima-site-cleanup-toggle";
  toggle.setAttribute("aria-label", "Search-page cleanup on this site");
  // moz-toggle reports a change with a "toggle" event; the current page's handler runs.
  toggle.addEventListener("toggle", () => node.onToggle?.());
  row.append(tick, text, toggle);
  node.append(row);
  return node;
}

async function paint(win) {
  const doc = win.document;
  const panel = doc.getElementById(PANEL);
  const footer = panel?.querySelector("#zen-site-data-footer");
  if (!footer) return;
  const node = section(doc);
  if (node.nextSibling !== footer) footer.before(node);
  const browser = win.gBrowser.selectedBrowser;
  node.hidden = true;
  const state = await cleanupState(browser);
  if (!state?.applies || win.gBrowser.selectedBrowser !== browser) return;
  const summary = cleanupSummary(state);
  // Nothing hidden and cleanup on: nothing to say.
  if (!state.off && !summary) return;
  const label = node.querySelector(".lima-site-cleanup-label");
  const detail = node.querySelector(".lima-site-cleanup-detail");
  const toggle = node.querySelector(".lima-site-cleanup-toggle");
  label.textContent = state.off ? "Search-page cleanup is off for this site" : summary;
  detail.textContent = state.off ? "AI answers, ads and Shorts show here." : "Turn off to show them on this site.";
  node.toggleAttribute("off", state.off);
  toggle.pressed = !state.off;
  node.onToggle = () => {
    setCleanup(browser, toggle.pressed);
    node.toggleAttribute("off", !toggle.pressed);
    label.textContent = toggle.pressed ? summary ?? "Search-page cleanup is on for this site" : "Search-page cleanup is off for this site";
    detail.textContent = toggle.pressed ? "Turn off to show them on this site." : "AI answers, ads and Shorts show here.";
  };
  node.hidden = false;
}

/** "Reset Site Settings" in the site panel's ⋯ menu, beside Zen's Clear
 * Cookies and Site Data: your permissions, zoom and cleanup choice for this
 * site back to their defaults, with Undo (LimaSiteSettings.reset). */
async function paintReset(win, menu) {
  const doc = win.document;
  let item = doc.getElementById("lima-site-reset");
  if (!item) {
    item = doc.createXULElement("menuitem");
    item.id = "lima-site-reset";
    item.setAttribute("label", "Reset Site Settings");
    item.addEventListener("command", () => {
      const { LimaSiteSettings } = ChromeUtils.importESModule("resource://lima/LimaSiteSettings.sys.mjs");
      doc.getElementById(PANEL)?.hidePopup?.();
      LimaSiteSettings.resetWithToast(win, win.gBrowser.selectedTab).catch(error => Cu.reportError(error));
    });
    const settings = doc.getElementById("context_zenOpenSiteSettings");
    if (settings) settings.before(item);
    else menu.append(item);
  }
  const tab = win.gBrowser.selectedTab;
  item.disabled = true;
  const { LimaSiteSettings } = ChromeUtils.importESModule("resource://lima/LimaSiteSettings.sys.mjs");
  const count = await LimaSiteSettings.changedCount(tab);
  item.disabled = !count;
  item.setAttribute("label", count ? `Reset Site Settings (${count})` : "Reset Site Settings");
}

export const LimaSiteInfo = {
  install(win) {
    if (win.limaSiteInfo) return;
    win.limaSiteInfo = true;
    shareOffSites();
    win.addEventListener("popupshowing", event => {
      if (event.target.id === PANEL) paint(win).catch(error => Cu.reportError(error));
      if (event.target.id === "zenSiteDataActions") paintReset(win, event.target).catch(error => Cu.reportError(error));
    });
  },
};
