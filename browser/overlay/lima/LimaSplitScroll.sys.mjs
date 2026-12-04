/* Scroll Together: the pages of one Zen split view scroll as one, by the
 * same distance, so two versions of a document or a page and its
 * translation stay side by side. Off until you turn it on for a split (its
 * tab menu, or ⌘K "Scroll Split View Together"); it lasts while the split
 * does, across restarts too (the split's id is kept in a pref; Zen keeps
 * split ids across restarts, pinned tabs' session data it doesn't).
 * Nothing listens to pages while no split scrolls together. */

import { registerSidebarAction } from "resource://lima/LimaSidebarActions.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, { SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs" });

const ACTOR = "LimaScrollSync";
/** Ids of the splits that scroll together, newest last. */
const REMEMBER = "lima.splitScroll.together";
const remembered = () => { try { const ids = JSON.parse(Services.prefs.getStringPref(REMEMBER, "[]")); return Array.isArray(ids) ? ids.map(String) : []; } catch { return []; } };
function remember(id, on) {
  const ids = remembered().filter(other => other !== id);
  if (on) ids.push(id);
  if (ids.length) Services.prefs.setStringPref(REMEMBER, JSON.stringify(ids.slice(-20)));
  else Services.prefs.clearUserPref(REMEMBER);
}
/** Split views (Zen's split-view tab groups) that scroll together. */
const together = new Set();
let registered = false;

const splitOf = tab => tab?.group?.hasAttribute?.("split-view-group") ? tab.group : null;
const windowOf = node => node?.ownerDocument?.defaultView;

function prune() {
  for (const group of together) if (!group.isConnected) together.delete(group);
}

function sync() {
  prune();
  const on = together.size > 0;
  if (on && !registered) {
    ChromeUtils.registerWindowActor(ACTOR, {
      parent: { esModuleURI: "resource://lima/actors/LimaScrollSyncParent.sys.mjs" },
      child: { esModuleURI: "resource://lima/actors/LimaScrollSyncChild.sys.mjs", events: { scroll: {}, pageshow: {} } },
      matches: ["http://*/*", "https://*/*", "file:///*"],
      messageManagerGroups: ["browsers"],
      safeForUntrustedWebProcess: true,
    });
    registered = true;
  } else if (!on && registered) {
    ChromeUtils.unregisterWindowActor(ACTOR);
    registered = false;
  }
}

/** Starts each page's actor so it knows where it is before you scroll. */
function prime(group) {
  for (const tab of group.tabs ?? []) {
    try { tab.linkedBrowser?.browsingContext?.currentWindowGlobal?.getActor(ACTOR).sendAsyncMessage("start"); } catch {}
  }
}

export const LimaSplitScroll = {
  splitOf,

  isOn(tab) {
    const group = splitOf(tab);
    return !!group && together.has(group);
  },

  /** Turns Scroll Together on or off for `tab`'s split view. Returns the new state, or null outside a split. */
  toggle(tab, value) {
    const group = splitOf(tab);
    if (!group) return null;
    const on = value ?? !together.has(group);
    if (on) together.add(group);
    else together.delete(group);
    group.toggleAttribute("lima-scroll-together", on);
    if (group.id) remember(group.id, on);
    sync();
    if (on) prime(group);
    return on;
  },

  /** A page in a split scrolled by (dx, dy): the others follow. */
  scrolled(browser, dx, dy) {
    const win = windowOf(browser);
    const tab = win?.gBrowser?.getTabForBrowser(browser);
    const group = splitOf(tab);
    // Only a page you can see scrolls, so a split that scrolls together is on screen.
    if (!group || !together.has(group)) return;
    for (const other of group.tabs) {
      if (other === tab || other.hasAttribute("pending")) continue;
      try {
        other.linkedBrowser.browsingContext.currentWindowGlobal.getActor(ACTOR).sendAsyncMessage("scrollBy", { dx, dy });
      } catch {}
    }
  },

  /** After a restart: splits that scrolled together do again. */
  restore(win) {
    const ids = new Set(remembered());
    if (!ids.size) return;
    for (const tab of win?.gBrowser?.tabs ?? []) {
      const group = splitOf(tab);
      if (group && !together.has(group) && ids.has(group.id)) this.toggle(tab, true);
    }
  },

  install(win = null) {
    if (win && !win.limaSplitScrollRestore) {
      // Zen rebuilds split views after the session is back, so each split
      // that appears (or tab that's restored into one) is checked as it
      // does; nothing runs while no split is remembered.
      const check = () => { if (!win.closed && remembered().length) win.setTimeout(() => this.restore(win), 0); };
      win.limaSplitScrollRestore = check;
      for (const name of ["TabGroupCreate", "TabGrouped", "SSTabRestored"]) win.gBrowser?.tabContainer?.addEventListener(name, check);
      lazy.SessionStore.promiseAllWindowsRestored.then(check).catch(() => {});
    }
    registerSidebarAction({
      id: "split-scroll", kinds: ["tab"], section: 30, order: 10, icon: "split",
      when: (win, tab) => !!splitOf(tab) && !tab.multiselected,
      label: (win, tab) => this.isOn(tab) ? "Stop Scrolling Together" : "Scroll Together",
      run: (win, tab) => this.toggle(tab),
    });
  },
};
