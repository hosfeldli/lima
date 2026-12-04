/* Opens Lima surfaces as ordinary Zen tabs, focusing an existing tab for the
 * same surface instead of duplicating it. */

import { limaPage } from "resource://lima-ui/lima-pages.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
});

/** A tab's address, including a tab Lima unloaded for memory (whose
 * browser reads about:blank until it's restored). */
export function tabURL(tab) {
  const spec = tab.linkedBrowser?.currentURI?.spec ?? "";
  if (tab.linkedPanel && !tab.hasAttribute("pending") && spec !== "about:blank") return spec;
  try {
    const state = JSON.parse(lazy.SessionStore.getTabState(tab));
    return state.entries?.[(state.index ?? state.entries.length) - 1]?.url ?? spec;
  } catch { return spec; }
}

/** A tab's title, including one that hasn't loaded yet (it can read New
 * Tab until it does): the name you gave it, or its page's saved title. */
export function tabTitle(tab) {
  if (typeof tab.zenStaticLabel === "string" && tab.zenStaticLabel) return tab.zenStaticLabel;
  if (tab.linkedPanel && !tab.hasAttribute("pending")) return tab.label;
  try {
    const state = JSON.parse(lazy.SessionStore.getTabState(tab));
    return state.entries?.[(state.index ?? state.entries.length) - 1]?.title || tab.label;
  } catch { return tab.label; }
}

/** Whether `win` is a Mini Lima window rather than a full Lima window. */
export function isMiniWindow(win) {
  return Boolean(win?.limaMini || win?.document?.documentElement?.hasAttribute("lima-mini"));
}

/** The frontmost full (non-Mini, non-private) Lima window, if any. */
export function mainWindow() {
  return lazy.BrowserWindowTracker.getOrderedWindows({ private: false })
    .find(win => !win.closed && !isMiniWindow(win)) ?? null;
}

export const LimaTabs = {
  openOrFocus(win, url, { background = false, triggeringPrincipal = Services.scriptSecurityManager.getSystemPrincipal() } = {}) {
    // Lima's own pages belong in a full window, never in Mini Lima.
    if (isMiniWindow(win)) {
      win = mainWindow() ?? win;
      if (!background) win.focus();
    }
    const gBrowser = win.gBrowser;
    const existing = [...gBrowser.tabs].find(tab => !tab.closing && tabURL(tab) === url);
    if (existing) {
      if (!background) gBrowser.selectedTab = existing;
      return existing;
    }
    // Lima's own pages (Settings, Tools, Activity, Scheduled Tasks…) share
    // one temporary tab, so they don't pile up at the foot of your sidebar.
    // One you saved keeps its page, and a page opened in the background
    // never replaces the one you're looking at.
    const kind = sharedKind(url);
    if (kind) {
      const utility = [...gBrowser.tabs].find(tab => !tab.closing && !tab.pinned && !(background && tab.selected) &&
        !hasUnsavedText(tab) && sharedKind(tabURL(tab)) === kind);
      // A tab Lima unloaded for memory can't take a new page; replace it.
      if (utility && (!utility.linkedPanel || utility.hasAttribute("pending"))) {
        const tab = gBrowser.addTab(url, {
          triggeringPrincipal,
          inBackground: background,
          index: utility.index,
        });
        if (!background) gBrowser.selectedTab = tab;
        gBrowser.removeTab(utility, { animate: false });
        return tab;
      }
      if (utility) {
        utility.linkedBrowser.loadURI(Services.io.newURI(url), { triggeringPrincipal });
        if (!background) gBrowser.selectedTab = utility;
        return utility;
      }
    }
    const tab = gBrowser.addTab(url, { triggeringPrincipal, inBackground: background });
    if (!background) gBrowser.selectedTab = tab;
    return tab;
  },
};

/** An unloaded tab has none, and Firefox throws if it's asked. */
function hasUnsavedText(tab) {
  const browser = tab.linkedBrowser;
  return !!browser?.browsingContext && browser.hasBeforeUnload === true;
}

/** Which tab a page shares: Lima's own pages share one, and workspace
 * overviews (what a workspace's header opens) share another. */
function sharedKind(url) {
  return isUtilityURL(url) ? "utility" : /^about:lima\?workspace=[^&#]+$/.test(url ?? "") ? "overview" : null;
}

/** Lima's own pages (ui/lima-pages.sys.mjs), which share a single tab; one
 * holding unsaved text (keepDraft in lib.js) is left alone. Notes, chats,
 * and captures keep tabs of their own. */
export function isUtilityURL(url) {
  const view = /^about:lima\?view=([a-z-]+)(?:[&#]|$)/.exec(url)?.[1];
  return !!limaPage(view) || url === "about:downloads";
}
