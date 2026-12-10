/* A crashed tab reloads by itself (roadmap E15).
 *
 * When the content process showing the tab in front crashes, Firefox puts
 * up its "Gah. Your tab just crashed." page. Lima instead brings that one tab
 * back (SessionStore's revive, the same as the page's Restore This Tab) and
 * says so in a small note: "This page crashed and was reloaded". Tabs in the
 * background that crashed with it are revived by Firefox already and load
 * when you go to them; other tabs are untouched.
 *
 * No loops: if the same tab, or a tab on the same site, crashes again
 * within a minute, Lima leaves Zen's crashed page with its Try Again.
 *
 * Settings → Help lists the sites whose tabs crashed this session (the site
 * only, never the address), for a bug report. Nothing is saved. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  showToast: "resource://lima/LimaToast.sys.mjs",
});

export const AGAIN_WITHIN_MS = 60_000;
export const CRASH_PREF = "lima.tabs.reloadCrashed";

const log = message => Services.console.logStringMessage(`[lima] tab crash: ${message}`);

/** The site to record: the host, without "www.", never the path or query. */
export function crashSite(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return parsed.protocol.replace(":", "");
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Whether to reload: not if this tab or site crashed within the last minute. */
export function shouldReload({ site, tabKey, now = Date.now(), recent = [] }) {
  return !recent.some(entry => now - entry.at < AGAIN_WITHIN_MS && (entry.tabKey === tabKey || (site && entry.site === site)));
}

/** This session's crashes: { at, site, tabKey, reloaded }. Sites only. */
const crashes = [];
let tabKeys = new WeakMap();
let nextKey = 1;
const keyOf = tab => { if (!tabKeys.has(tab)) tabKeys.set(tab, nextKey++); return tabKeys.get(tab); };

export const LimaTabCrash = {
  install(win) {
    if (win.limaTabCrash) return;
    win.limaTabCrash = true;
    // Gecko fires this on the browser that crashed, before its own handler
    // decides between the crashed page (in front) and a revive (behind).
    win.addEventListener("oop-browser-crashed", event => {
      if (!event.isTopFrame) return; // a crashed frame inside a page shows its own placeholder
      const browser = event.originalTarget;
      const tab = win.gBrowser?.getTabForBrowser(browser);
      if (!tab) return;
      this.crashed(win, tab, browser.currentURI?.spec ?? "").catch(error => log(error));
    }, true);
  },

  async crashed(win, tab, url) {
    const site = crashSite(url);
    const tabKey = keyOf(tab);
    const selected = win.gBrowser.selectedTab === tab;
    const reload = selected && Services.prefs.getBoolPref(CRASH_PREF, true) && shouldReload({ site, tabKey, recent: crashes });
    crashes.push({ at: Date.now(), site, tabKey, reloaded: reload, selected });
    if (crashes.length > 50) crashes.shift();
    if (!reload) return false;
    // Wait for Firefox to finish with the crash (its crashed page, or the
    // "crashed" mark), then revive the one tab.
    for (let i = 0; i < 100; i++) {
      if (win.closed || tab.closing) return false;
      if (tab.hasAttribute("crashed") || tab.linkedBrowser.currentURI?.spec === "about:tabcrashed"
          || tab.linkedBrowser.documentURI?.spec?.startsWith("about:tabcrashed")) break;
      await new Promise(resolve => win.setTimeout(resolve, 50));
    }
    lazy.SessionStore.reviveCrashedTab(tab);
    // A revived tab waits to be selected; it's in front already, so load it now.
    if (tab.hasAttribute("pending") && win.gBrowser.selectedTab === tab) {
      lazy.SessionStore.restoreTabContent?.(tab) ?? tab.linkedBrowser.reload();
    }
    lazy.showToast(win, { title: "This page crashed and was reloaded", detail: site || "" });
    log(`reloaded a tab on ${site || "a page"}`);
    return true;
  },

  /** Sites whose tabs crashed this session, newest first, for Diagnostics. */
  recent() {
    return crashes.slice().reverse().map(({ at, site, reloaded, selected }) => ({ at, site, reloaded, selected }));
  },

  /** Tests: forget this session's crashes. */
  reset() { crashes.length = 0; tabKeys = new WeakMap(); },
};
