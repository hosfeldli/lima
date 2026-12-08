/* Lima's line in Zen's site panel (the site controls at the end of the
 * address field). When search-page cleanup hid something on the page, a
 * quiet accent tick says what ("Lima hid 3 AI answers and 2 ads on this
 * page") with a switch that turns cleanup off for this site. The page
 * itself never shows a badge. Turning it off shows what was hidden at once;
 * turning it back on hides it again, without a reload.
 *
 * Above it, ad blocking's line: "Ads blocked: 14" with a switch for the
 * site (LimaAdBlock); changing it reloads the page. Above that, after Try
 * Again with Fewer Protections made a site load (LimaSiteHealth), what it
 * turned off there, with a switch that restores it. */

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

function section(doc, id = "lima-site-cleanup", name = "Search-page cleanup on this site") {
  let node = doc.getElementById(id);
  if (node) return node;
  node = doc.createXULElement("vbox");
  node.id = id;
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
  toggle.setAttribute("aria-label", name);
  // moz-toggle reports a change with a "toggle" event; the current page's handler runs.
  toggle.addEventListener("toggle", () => node.onToggle?.());
  row.append(tick, text, toggle);
  node.append(row);
  return node;
}

/** A quiet link under the panel's permissions to every site's, in Settings,
 * and Forget This Site for the one you're on. */
function overviewLinks(win, footer) {
  const doc = win.document;
  let node = doc.getElementById("lima-site-overview");
  if (!node) {
    node = doc.createXULElement("hbox");
    node.id = "lima-site-overview";
    node.className = "zen-site-data-section lima-site-overview";
    node.setAttribute("align", "center");
    const link = (id, label, run) => {
      const button = doc.createXULElement("toolbarbutton");
      button.id = id;
      button.className = "lima-site-overview-link";
      button.setAttribute("label", label);
      button.addEventListener("command", () => { doc.getElementById(PANEL)?.hidePopup?.(); run(); });
      return button;
    };
    const { LimaTabs } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
    const { LimaTranslate } = ChromeUtils.importESModule("resource://lima/LimaTranslate.sys.mjs");
    node.append(
      // Firefox's on-device translation, offered only for a page in another language.
      link("lima-site-translate", "Translate This Page", async () => {
        const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
        try {
          if (LimaTranslate.translated(win.gBrowser.selectedBrowser)) return void LimaTranslate.restore(win);
          const result = await LimaTranslate.translate(win);
          if (result?.notice) showToast(win, { title: result.notice, undo: result.undo });
        } catch (error) { showToast(win, { title: "Couldn't translate this page", detail: String(error?.message ?? error), tone: "bad" }); }
      }),
      link("lima-site-all-permissions", "All Site Permissions…", () => LimaTabs.openOrFocus(win, "about:lima?view=integrations&section=permissions")),
      link("lima-site-forget", "Forget This Site…", async () => {
        const host = win.gBrowser.selectedBrowser.currentURI?.host;
        if (!host) return;
        const { ask, showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
        const { LimaPrivacy } = ChromeUtils.importESModule("resource://lima/LimaPrivacy.sys.mjs");
        if (!await ask(win, { title: `Forget ${host}?`, detail: "Its cookies, storage and caches are deleted, so you'll be signed out there. History and permissions stay.",
          confirm: "Forget" })) return;
        await LimaPrivacy.forgetSite(host);
        showToast(win, { title: `Forgot ${host}`, detail: "Reload the page to start fresh." });
      }));
  }
  if (node.parentNode !== footer.parentNode) footer.before(node);
  const web = /^https?:/.test(win.gBrowser.selectedBrowser.currentURI?.spec ?? "");
  const isPrivate = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs").PrivateBrowsingUtils.isWindowPrivate(win);
  node.hidden = isPrivate;
  node.querySelector("#lima-site-forget").hidden = !web;
  paintTranslate(win, node.querySelector("#lima-site-translate")).catch(error => Cu.reportError(error));
}

/** "Translate from French" for a page in another language, "Show Original"
 * once it's translated, nothing otherwise. */
async function paintTranslate(win, button) {
  button.hidden = true;
  const browser = win.gBrowser.selectedBrowser;
  const { LimaTranslate } = ChromeUtils.importESModule("resource://lima/LimaTranslate.sys.mjs");
  const state = await LimaTranslate.state(browser);
  if (!state || win.gBrowser.selectedBrowser !== browser) return;
  if (state.translated) button.setAttribute("label", "Show Original");
  else if (state.foreign && state.supported) button.setAttribute("label", `Translate from ${state.fromName}`);
  else return;
  button.hidden = false;
}

/** "Forget when closed": clears this site's cookies and history when its
 * last tab closes (LimaForgetOnClose). Web pages in regular windows only. */
function forgetOnClose(win, footer) {
  const doc = win.document;
  let node = doc.getElementById("lima-site-forget-close");
  if (!node) {
    node = doc.createXULElement("vbox");
    node.id = "lima-site-forget-close";
    node.className = "zen-site-data-section";
    const row = doc.createXULElement("hbox");
    row.setAttribute("align", "center");
    row.className = "lima-site-forget-row";
    const text = doc.createXULElement("vbox");
    text.setAttribute("flex", "1");
    const label = doc.createXULElement("label");
    label.className = "lima-site-forget-label";
    label.textContent = "Forget when closed";
    const detail = doc.createXULElement("label");
    detail.className = "lima-site-forget-detail";
    text.append(label, detail);
    const toggle = doc.createElementNS(HTML, "moz-toggle");
    toggle.className = "lima-site-forget-toggle";
    toggle.setAttribute("aria-label", "Forget this site when its last tab closes");
    toggle.addEventListener("toggle", () => node.onToggle?.());
    row.append(text, toggle);
    node.append(row);
  }
  const overview = doc.getElementById("lima-site-overview");
  const before = overview?.parentNode === footer.parentNode ? overview : footer;
  if (node.nextSibling !== before) before.before(node);
  const { LimaForgetOnClose, siteOf } = ChromeUtils.importESModule("resource://lima/LimaForgetOnClose.sys.mjs");
  const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
  const url = win.gBrowser.selectedBrowser.currentURI?.spec ?? "";
  const site = siteOf(url);
  node.hidden = !site || PrivateBrowsingUtils.isWindowPrivate(win);
  if (node.hidden) return;
  const toggle = node.querySelector(".lima-site-forget-toggle");
  const detail = node.querySelector(".lima-site-forget-detail");
  const paintState = on => {
    toggle.pressed = on;
    detail.textContent = on ? `When the last ${site} tab closes, its cookies and history are cleared.` : "Clear this site's cookies and history when its last tab closes.";
  };
  paintState(LimaForgetOnClose.forgets(url));
  node.onToggle = () => paintState(LimaForgetOnClose.set(url, toggle.pressed).on);
}

/** "Ads blocked: 14" with a switch that turns ad blocking off for this
 * site (it joins the allow list in Settings) and reloads the page. */
function paintAdBlock(win, footer) {
  const doc = win.document;
  const node = section(doc, "lima-site-adblock", "Block ads on this site");
  if (node.nextSibling !== footer) footer.before(node);
  const browser = win.gBrowser.selectedBrowser;
  const { LimaAdBlock } = ChromeUtils.importESModule("resource://lima/LimaAdBlock.sys.mjs");
  const state = LimaAdBlock.siteState(win, browser);
  node.hidden = !state.applies;
  if (!state.applies) return;
  const label = node.querySelector(".lima-site-cleanup-label");
  const detail = node.querySelector(".lima-site-cleanup-detail");
  const toggle = node.querySelector(".lima-site-cleanup-toggle");
  const show = blocking => {
    node.toggleAttribute("off", !blocking);
    // The accent only when it did something here.
    node.toggleAttribute("idle", blocking && !state.count);
    label.textContent = blocking ? `Ads blocked: ${state.countText}` : `Ads aren't blocked on ${state.host}`;
    detail.textContent = blocking ? "Turn off for this site if something doesn't work." : "Turn on to block ads here again.";
  };
  toggle.pressed = !state.allowed;
  show(!state.allowed);
  node.onToggle = () => {
    const blocking = toggle.pressed;
    show(blocking);
    LimaAdBlock.setSite(state.host, blocking)
      .then(() => { if (browser.currentURI?.host === state.host) browser.reload(); })
      .catch(error => Cu.reportError(error));
  };
}

/** "Fewer protections on this site", when Try Again with Fewer Protections
 * made it load (LimaSiteHealth): what's off, and a switch that puts it back. */
function paintSiteFix(win, before) {
  const doc = win.document;
  const node = section(doc, "lima-site-fix", "Lima's protections on this site");
  if (node.nextSibling !== before) before.before(node);
  const browser = win.gBrowser.selectedBrowser;
  const { LimaSiteHealth } = ChromeUtils.importESModule("resource://lima/LimaSiteHealth.sys.mjs");
  const { changeLabel } = ChromeUtils.importESModule("resource://lima/ui/site-health.sys.mjs");
  let host = "";
  try { host = browser.currentURI?.host ?? ""; } catch {}
  const fix = host ? LimaSiteHealth.fixFor(host) : null;
  node.hidden = !fix;
  if (!fix) return;
  const label = node.querySelector(".lima-site-cleanup-label");
  const detail = node.querySelector(".lima-site-cleanup-detail");
  const toggle = node.querySelector(".lima-site-cleanup-toggle");
  const changes = fix.changes.filter(id => id !== "connections").map(changeLabel);
  node.toggleAttribute("off", true);
  label.textContent = "Fewer protections on this site";
  detail.textContent = changes.length ? `So it loads: ${changes.join(", ")}. Turn on to restore them.` : "Turn on to restore them.";
  toggle.pressed = false;
  node.onToggle = () => {
    if (!toggle.pressed) return;
    node.toggleAttribute("off", false);
    label.textContent = "Protections restored";
    detail.textContent = "The page reloads with them on.";
    LimaSiteHealth.restore(fix.host, browser).catch(error => Cu.reportError(error));
  };
}

async function paint(win) {
  const doc = win.document;
  const panel = doc.getElementById(PANEL);
  const footer = panel?.querySelector("#zen-site-data-footer");
  if (!footer) return;
  try { overviewLinks(win, footer); } catch (error) { Cu.reportError(error); }
  try { forgetOnClose(win, footer); } catch (error) { Cu.reportError(error); }
  try { paintAdBlock(win, doc.getElementById("lima-site-overview") ?? footer); } catch (error) { Cu.reportError(error); }
  try { paintSiteFix(win, doc.getElementById("lima-site-adblock") ?? footer); } catch (error) { Cu.reportError(error); }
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
